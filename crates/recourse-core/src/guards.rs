use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuardViolationKind {
    NullByte,
    PathTraversal,
    SensitivePath,
    DisallowedScheme,
    SsrfLoopback,
    SsrfPrivateIp,
    SsrfMetadata,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArgumentViolation {
    pub json_path: String,
    pub kind: GuardViolationKind,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArgumentGuardConfig {
    pub block_ssrf: bool,
    pub block_path_traversal: bool,
    pub allowed_paths: Vec<String>,
}

impl Default for ArgumentGuardConfig {
    fn default() -> Self {
        Self {
            block_ssrf: true,
            block_path_traversal: true,
            allowed_paths: Vec::new(),
        }
    }
}

/// Recursively inspects all string values inside incoming `tools/call` arguments
/// for path traversal, sensitive credential file access, and SSRF targets.
pub fn inspect_tool_arguments(
    args: &Value,
    config: &ArgumentGuardConfig,
) -> Result<(), ArgumentViolation> {
    inspect_value(args, "$", config)
}

fn inspect_value(
    value: &Value,
    path: &str,
    config: &ArgumentGuardConfig,
) -> Result<(), ArgumentViolation> {
    match value {
        Value::String(s) => inspect_string(s, path, config),
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                inspect_value(item, &format!("{path}[{idx}]"), config)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (key, val) in map {
                inspect_value(val, &format!("{path}.{key}"), config)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn inspect_string(
    raw: &str,
    path: &str,
    config: &ArgumentGuardConfig,
) -> Result<(), ArgumentViolation> {
    if config.block_path_traversal {
        if raw.contains('\0') {
            return Err(ArgumentViolation {
                json_path: path.to_string(),
                kind: GuardViolationKind::NullByte,
                detail: "null byte detected in tool argument".to_string(),
            });
        }

        if !is_path_allowlisted(raw, &config.allowed_paths) {
            check_path_traversal_and_sensitive(raw, path)?;
        }
    }

    if config.block_ssrf {
        check_ssrf_urls(raw, path)?;
    }

    Ok(())
}

fn is_path_allowlisted(value: &str, allowed_paths: &[String]) -> bool {
    if allowed_paths.is_empty() {
        return false;
    }
    let normalized = value.trim().replace('\\', "/");
    allowed_paths.iter().any(|allowed| {
        let a = allowed.trim().replace('\\', "/");
        !a.is_empty() && (normalized == a || normalized.starts_with(&format!("{}/", a.trim_end_matches('/'))))
    })
}

fn check_path_traversal_and_sensitive(raw: &str, path: &str) -> Result<(), ArgumentViolation> {
    // Check both raw and basic percent-decoded form for traversal evasion
    let decoded = basic_percent_decode(raw);
    for candidate in [raw, decoded.as_str()] {
        let normalized = candidate.replace('\\', "/");
        let lower = normalized.to_lowercase();

        if lower.contains("../") || lower.ends_with("/..") || lower == ".." {
            return Err(ArgumentViolation {
                json_path: path.to_string(),
                kind: GuardViolationKind::PathTraversal,
                detail: "parent-directory traversal (`../` or `..\\`) blocked by policy".to_string(),
            });
        }

        const SENSITIVE_MARKERS: &[&str] = &[
            "/.env",
            ".ssh/",
            "id_rsa",
            "id_ed25519",
            "/etc/passwd",
            "/etc/shadow",
        ];
        if lower == ".env"
            || lower.starts_with(".env.")
            || lower.starts_with(".env/")
            || lower.contains("/.env.")
            || lower.ends_with("/.env")
            || lower == ".ssh"
            || SENSITIVE_MARKERS.iter().any(|m| lower.contains(m))
        {
            return Err(ArgumentViolation {
                json_path: path.to_string(),
                kind: GuardViolationKind::SensitivePath,
                detail: format!("access to sensitive system/credential path blocked in `{path}`"),
            });
        }
    }

    Ok(())
}

fn check_ssrf_urls(raw: &str, path: &str) -> Result<(), ArgumentViolation> {
    let lower = raw.to_lowercase();

    // Scan for URL schemes anywhere in the string (direct values or embedded URLs)
    const ALL_SCHEMES: &[(&str, bool)] = &[
        ("http://", true),
        ("https://", true),
        ("file://", false),
        ("gopher://", false),
        ("ftp://", false),
        ("dict://", false),
        ("ldap://", false),
    ];

    for (scheme, allowed_scheme) in ALL_SCHEMES {
        let mut search_from = 0usize;
        // Slice strictly into `lower` (never `raw`): `str::to_lowercase()` can change
        // UTF-8 byte lengths (e.g., 'İ' 2->3 bytes, 'K' 3->1 byte).
        while let Some(slice) = lower.get(search_from..) {
            let Some(rel) = slice.find(scheme) else {
                break;
            };
            let start = search_from + rel;
            // Ensure scheme isn't just a suffix of a word like "myhttp://"
            let valid_boundary = start == 0
                || !lower
                    .get(..start)
                    .and_then(|s| s.chars().next_back())
                    .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
            if valid_boundary {
                if !allowed_scheme {
                    return Err(ArgumentViolation {
                        json_path: path.to_string(),
                        kind: GuardViolationKind::DisallowedScheme,
                        detail: format!(
                            "disallowed URL scheme `{}` blocked by SSRF guard",
                            scheme.trim_end_matches("://")
                        ),
                    });
                }
                if let Some(after_scheme) = lower.get(start + scheme.len()..)
                    && let Some(host) = extract_url_host(after_scheme)
                {
                    classify_ssrf_host(&host, path)?;
                }
            }
            search_from = start + scheme.len();
        }
    }

    Ok(())
}

fn extract_url_host(after_scheme: &str) -> Option<String> {
    // Stop at path, query, fragment, or whitespace/quote delimiters
    let authority_end = after_scheme
        .find(|c: char| {
            matches!(
                c,
                '/' | '?' | '#' | ' ' | '\t' | '\n' | '\r' | '"' | '\'' | ')' | '>' | ','
            )
        })
        .unwrap_or(after_scheme.len());
    let mut authority = after_scheme.get(..authority_end)?;
    if authority.is_empty() {
        return None;
    }

    // Strip optional userinfo (`user:pass@host`)
    if let Some(at_pos) = authority.rfind('@') {
        authority = authority.get(at_pos + 1..)?;
    }

    if authority.starts_with('[') {
        // Bracketed IPv6 literal: [::1]:8080
        let close = authority.find(']')?;
        return Some(authority.get(1..close)?.to_string());
    }

    // Strip port if present (`host:port`)
    let host = match authority.split_once(':') {
        Some((h, _)) => h,
        None => authority,
    };
    if host.is_empty() {
        None
    } else {
        Some(host.trim_end_matches('.').to_lowercase())
    }
}

fn classify_ssrf_host(host: &str, path: &str) -> Result<(), ArgumentViolation> {
    let lower = host.to_lowercase();

    if lower == "metadata.google.internal" || lower == "metadata.goog" {
        return Err(ArgumentViolation {
            json_path: path.to_string(),
            kind: GuardViolationKind::SsrfMetadata,
            detail: format!("cloud metadata host `{host}` blocked by SSRF guard"),
        });
    }

    if lower == "localhost" || lower.ends_with(".localhost") || lower == "ip6-localhost" {
        return Err(ArgumentViolation {
            json_path: path.to_string(),
            kind: GuardViolationKind::SsrfLoopback,
            detail: format!("loopback host `{host}` blocked by SSRF guard"),
        });
    }

    // Standard IPv4 / IPv6 parsing
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return classify_ip(ip, host, path);
    }

    // Catch alternate numeric IPv4 encodings (e.g. decimal 2130706433 or hex 0x7f000001)
    if let Some(v4) = parse_obfuscated_ipv4(&lower) {
        return classify_ip(IpAddr::V4(v4), host, path);
    }

    Ok(())
}

fn classify_ip(ip: IpAddr, host: &str, path: &str) -> Result<(), ArgumentViolation> {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            if octets[0] == 169 && octets[1] == 254 {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfMetadata,
                    detail: format!("link-local / cloud metadata IP `{host}` blocked by SSRF guard"),
                });
            }
            if v4.is_loopback() || octets[0] == 0 {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfLoopback,
                    detail: format!("loopback IP `{host}` blocked by SSRF guard"),
                });
            }
            if v4.is_private() {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfPrivateIp,
                    detail: format!("RFC1918 private IP `{host}` blocked by SSRF guard"),
                });
            }
            Ok(())
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return classify_ip(IpAddr::V4(mapped), host, path);
            }
            if v6.is_loopback() || v6 == Ipv6Addr::UNSPECIFIED {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfLoopback,
                    detail: format!("IPv6 loopback address `{host}` blocked by SSRF guard"),
                });
            }
            let seg0 = v6.segments()[0];
            // Unique Local Address fc00::/7 or Link-Local fe80::/10
            if (seg0 & 0xfe00) == 0xfc00 {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfPrivateIp,
                    detail: format!("IPv6 private (ULA) address `{host}` blocked by SSRF guard"),
                });
            }
            if (seg0 & 0xffc0) == 0xfe80 {
                return Err(ArgumentViolation {
                    json_path: path.to_string(),
                    kind: GuardViolationKind::SsrfMetadata,
                    detail: format!("IPv6 link-local address `{host}` blocked by SSRF guard"),
                });
            }
            Ok(())
        }
    }
}

fn parse_obfuscated_ipv4(host: &str) -> Option<Ipv4Addr> {
    if let Some(hex_part) = host.strip_prefix("0x") {
        let val = u32::from_str_radix(hex_part, 16).ok()?;
        return Some(Ipv4Addr::from(val));
    }
    if host.chars().all(|c| c.is_ascii_digit()) && !host.is_empty() {
        let val = host.parse::<u32>().ok()?;
        return Some(Ipv4Addr::from(val));
    }
    None
}

fn basic_percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((h << 4) | l);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blocks_ssrf_metadata_loopback_rfc1918_and_schemes() {
        let cfg = ArgumentGuardConfig::default();

        let err = inspect_tool_arguments(
            &json!({ "url": "http://169.254.169.254/latest/meta-data/" }),
            &cfg,
        )
        .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfMetadata);

        let err = inspect_tool_arguments(
            &json!({ "url": "http://metadata.google.internal/computeMetadata/v1/" }),
            &cfg,
        )
        .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfMetadata);

        let err = inspect_tool_arguments(&json!({ "url": "http://127.0.0.1:4310/api/v1/health" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfLoopback);

        let err = inspect_tool_arguments(&json!({ "url": "http://[::1]:8080/admin" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfLoopback);

        let err = inspect_tool_arguments(&json!({ "url": "http://localhost/internal" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfLoopback);

        let err = inspect_tool_arguments(&json!({ "url": "http://10.0.1.5/secrets" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfPrivateIp);

        let err = inspect_tool_arguments(&json!({ "url": "http://172.16.0.9/db" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfPrivateIp);

        let err = inspect_tool_arguments(&json!({ "url": "http://192.168.1.1/router" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfPrivateIp);

        let err = inspect_tool_arguments(&json!({ "url": "file:///etc/hostname" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::DisallowedScheme);

        let err = inspect_tool_arguments(&json!({ "url": "gopher://example.com:70/1" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::DisallowedScheme);

        let err = inspect_tool_arguments(&json!({ "url": "ftp://example.com/file" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::DisallowedScheme);

        // Public HTTPS URLs pass cleanly
        assert!(
            inspect_tool_arguments(&json!({ "url": "https://api.stripe.com/v1/charges" }), &cfg)
                .is_ok()
        );
    }

    #[test]
    fn blocks_path_traversal_null_bytes_and_sensitive_files() {
        let cfg = ArgumentGuardConfig::default();

        let err = inspect_tool_arguments(&json!({ "nested": { "file": "../../.env" } }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::PathTraversal);
        assert_eq!(err.json_path, "$.nested.file");

        let err = inspect_tool_arguments(&json!({ "file": "..\\windows\\win.ini" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::PathTraversal);

        let err = inspect_tool_arguments(&json!({ "file": "report\0.pdf" }), &cfg).unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::NullByte);

        let err = inspect_tool_arguments(&json!({ "file": "/home/user/.ssh/id_rsa" }), &cfg)
            .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SensitivePath);

        let err = inspect_tool_arguments(&json!({ "file": "/etc/passwd" }), &cfg).unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SensitivePath);

        // Allowlisted path bypasses sensitive/traversal check
        let allow_cfg = ArgumentGuardConfig {
            allowed_paths: vec!["/safe/config/.env.example".to_string()],
            ..Default::default()
        };
        assert!(inspect_tool_arguments(&json!({ "file": "/safe/config/.env.example" }), &allow_cfg).is_ok());

        // Normal strings pass
        assert!(
            inspect_tool_arguments(
                &json!({ "table": "customers", "id": "cust_42", "values": { "tier": "pro" } }),
                &cfg
            )
            .is_ok()
        );
    }

    #[test]
    fn unicode_case_folding_length_change_never_panics_in_ssrf_guard() {
        let cfg = ArgumentGuardConfig::default();
        // 'İ' (U+0130) expands from 2 bytes to 3 bytes when lowercased; 'K' shrinks from 3 bytes to 1 byte.
        let err = inspect_tool_arguments(
            &json!({ "url": "İ http://169.254.169.254/latest/meta-data/" }),
            &cfg,
        )
        .unwrap_err();
        assert_eq!(err.kind, GuardViolationKind::SsrfMetadata);

        assert!(
            inspect_tool_arguments(
                &json!({ "note": "KKK https://api.stripe.com/v1/charges İİİ" }),
                &cfg
            )
            .is_ok()
        );
    }
}
