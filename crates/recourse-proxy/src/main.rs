use clap::{Parser, Subcommand};
use recourse_core::RecourseConfig;
use recourse_proxy::demo::DemoUpstream;
use recourse_proxy::proxy::ProxyEngine;
use recourse_proxy::server::{
    build_router_with_security, load_or_generate_receipt_engine, resolve_bind_addr_and_auth,
};
use recourse_proxy::stdio::run_stdio_loop;
use recourse_store::RecourseStore;
use std::path::PathBuf;
use std::sync::Arc;
use tracing::info;
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(
    name = "recourse",
    version,
    about = "Recourse — Transactional Action & Rollback Proxy for AI Agents (ACID for Agents)"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Start the Recourse MCP proxy (Streamable HTTP + Admin REST/SSE or stdio)
    Proxy {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
        #[arg(long, env = "RECOURSE_ADMIN_TOKEN")]
        admin_token: Option<String>,
        #[arg(long, default_value_t = false)]
        with_demo_upstream: bool,
        #[arg(long, default_value_t = false)]
        stdio: bool,
    },
    /// List recorded agent runs from the SQLite WAL journal
    Runs {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
        #[arg(long, default_value_t = 25)]
        limit: i64,
    },
    /// Execute LIFO rollback for a run
    Rollback {
        run_id: String,
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
        #[arg(long, default_value_t = false)]
        force: bool,
    },
    /// Verify Ed25519 signature and SHA-256 hash chain for a run
    Verify {
        run_id: String,
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
    /// Inspect or resolve staged L2 transactions
    Stage {
        #[command(subcommand)]
        action: StageAction,
    },
    /// Manage recourse.lock MCP tool schema pinning
    Lock {
        #[command(subcommand)]
        action: LockAction,
    },
}

#[derive(Debug, Subcommand)]
enum LockAction {
    /// Fetch allowed tools from configured upstreams and write recourse.lock
    Init {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
        #[arg(long, default_value = "cli")]
        approved_by: String,
    },
    /// Verify live upstream tools/list schemas against recourse.lock (exits non-zero on drift)
    Verify {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
    /// Print diffs for currently blocked rug-pull / unpinned schema alerts
    Diff {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
}

#[derive(Debug, Subcommand)]
enum StageAction {
    /// List all pending STAGED L2 transactions
    List {
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
    /// Approve and execute a STAGED L2 transaction
    Approve {
        tx_id: String,
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
    /// Reject a STAGED L2 transaction without side effects
    Reject {
        tx_id: String,
        #[arg(long)]
        reason: Option<String>,
        #[arg(long, default_value = "recourse.toml")]
        config: PathBuf,
    },
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();

    // In stdio mode, logs must never pollute stdout (reserved strictly for JSON-RPC frames).
    let is_stdio = matches!(cli.command, Commands::Proxy { stdio: true, .. });
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    if is_stdio {
        tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_writer(std::io::stderr)
            .init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    match cli.command {
        Commands::Proxy {
            config,
            host,
            port,
            admin_token,
            with_demo_upstream,
            stdio,
        } => {
            let cfg = RecourseConfig::from_file(&config)?;
            let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
            let receipt_engine =
                load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
            let demo = if with_demo_upstream {
                Some(DemoUpstream::connect("sqlite://recourse_demo_upstream.db?mode=rwc").await?)
            } else {
                None
            };

            let engine = Arc::new(ProxyEngine::new(cfg.clone(), store, receipt_engine, demo));

            if stdio {
                info!("Recourse proxy running in stdio mode (MCP 2025-11-25)");
                run_stdio_loop(engine).await?;
                return Ok(());
            }

            let (addr, effective_token) = resolve_bind_addr_and_auth(
                host.as_deref(),
                port,
                &cfg.proxy.listen_addr,
                admin_token.as_deref(),
            )?;

            let router = build_router_with_security(engine, effective_token);
            let listener = tokio::net::TcpListener::bind(addr).await?;
            info!(%addr, with_demo_upstream, "Recourse HTTP MCP proxy & Control Plane API listening");
            axum::serve(listener, router).await?;
        }
        Commands::Runs { config, limit } => {
            let cfg = RecourseConfig::from_file(&config)?;
            let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
            let runs = store.list_runs(limit).await?;
            println!(
                "{:<14} {:<24} {:<12} {:>6} {:>10}",
                "RUN ID", "AGENT", "STATUS", "WRITES", "SPEND(c)"
            );
            for r in runs {
                println!(
                    "{:<14} {:<24} {:<12} {:>6} {:>10}",
                    r.id, r.agent_id, r.status, r.blast_writes_count, r.blast_spend_cents
                );
            }
        }
        Commands::Rollback {
            run_id,
            config,
            force,
        } => {
            let cfg = RecourseConfig::from_file(&config)?;
            let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
            let receipt_engine =
                load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
            let demo = if cfg
                .upstreams
                .values()
                .any(|u| u.endpoint.contains("/demo-upstream/"))
            {
                Some(DemoUpstream::connect("sqlite://recourse_demo_upstream.db?mode=rwc").await?)
            } else {
                None
            };
            let engine = ProxyEngine::new(cfg, store, receipt_engine, demo);
            let report = engine.rollback_run(&run_id, force).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            if report.conflict.is_some() {
                std::process::exit(2);
            }
        }
        Commands::Verify { run_id, config } => {
            let cfg = RecourseConfig::from_file(&config)?;
            let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
            let report = store.verify_run_chain(&run_id).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            if !report.valid {
                std::process::exit(1);
            }
        }
        Commands::Stage { action } => match action {
            StageAction::List { config } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let staged = store.list_staged_transactions().await?;
                println!("{}", serde_json::to_string_pretty(&staged)?);
            }
            StageAction::Approve { tx_id, config } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let receipt_engine =
                    load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
                let demo = if cfg
                    .upstreams
                    .values()
                    .any(|u| u.endpoint.contains("/demo-upstream/"))
                {
                    Some(
                        DemoUpstream::connect("sqlite://recourse_demo_upstream.db?mode=rwc")
                            .await?,
                    )
                } else {
                    None
                };
                let engine = ProxyEngine::new(cfg, store, receipt_engine, demo);
                let res = engine.approve_staged(&tx_id).await?;
                println!("{}", serde_json::to_string_pretty(&res)?);
            }
            StageAction::Reject {
                tx_id,
                reason,
                config,
            } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let receipt_engine =
                    load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
                let engine = ProxyEngine::new(cfg, store, receipt_engine, None);
                let res = engine.reject_staged(&tx_id, reason.as_deref()).await?;
                println!("{}", serde_json::to_string_pretty(&res)?);
            }
        },
        Commands::Lock { action } => match action {
            LockAction::Init {
                config,
                approved_by,
            } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let receipt_engine =
                    load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
                let demo = if cfg
                    .upstreams
                    .values()
                    .any(|u| u.endpoint.contains("/demo-upstream/"))
                {
                    Some(
                        DemoUpstream::connect("sqlite://recourse_demo_upstream.db?mode=rwc")
                            .await?,
                    )
                } else {
                    None
                };
                let engine = ProxyEngine::new(cfg.clone(), store, receipt_engine, demo);
                let lf = engine.init_lockfile(&approved_by).await?;
                println!(
                    "Pinned {} allowed tool(s) to {}",
                    lf.tools.len(),
                    cfg.lockfile.path
                );
                for t in &lf.tools {
                    println!("  {:<10} {:<16} {}", t.server, t.tool_name, &t.sha256[..16]);
                }
            }
            LockAction::Verify { config } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let receipt_engine =
                    load_or_generate_receipt_engine(cfg.proxy.signing_key_env.as_deref());
                let demo = if cfg
                    .upstreams
                    .values()
                    .any(|u| u.endpoint.contains("/demo-upstream/"))
                {
                    Some(
                        DemoUpstream::connect("sqlite://recourse_demo_upstream.db?mode=rwc")
                            .await?,
                    )
                } else {
                    None
                };
                let engine = ProxyEngine::new(cfg, store, receipt_engine, demo);
                let report = engine.verify_lockfile_live().await?;
                println!("{}", serde_json::to_string_pretty(&report)?);
                if !report.valid {
                    std::process::exit(1);
                }
            }
            LockAction::Diff { config } => {
                let cfg = RecourseConfig::from_file(&config)?;
                let store = RecourseStore::connect(&cfg.proxy.database_url).await?;
                let alerts = store.list_schema_alerts(50).await?;
                let blocked: Vec<_> = alerts
                    .into_iter()
                    .filter(|a| a.status == recourse_store::AlertStatus::Blocked)
                    .collect();
                if blocked.is_empty() {
                    println!("No active rug-pull or unpinned schema alerts.");
                } else {
                    println!("{}", serde_json::to_string_pretty(&blocked)?);
                }
            }
        },
    }

    Ok(())
}
