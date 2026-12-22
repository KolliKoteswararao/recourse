use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

pub const DEFAULT_MAX_RESPONSE_BYTES: usize = 65_536;
pub const TRUNCATION_MARKER: &str = "[TRUNCATED BY RECOURSE]";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DlpReport {
    pub redacted_count: usize,
    pub redacted_types: Vec<String>,
    pub truncated: bool,
    pub original_bytes: usize,
}

/// Scans an upstream tool response JSON payload for high-signal secrets, replaces matches
/// deterministically in place, and caps total serialized size to `max_response_bytes`.
pub fn scrub_response_value(
    value: &Value,
    enable_redaction: bool,
    max_response_bytes: usize,
) -> (Value, DlpReport) {
    let mut redacted_count = 0usize;
    let mut types = BTreeSet::new();

    let mut scrubbed = if enable_redaction {
        redact_value_recursive(value, &mut redacted_count, &mut types)
    } else {
        value.clone()
    };

    let serialized = serde_json::to_string(&scrubbed).unwrap_or_default();
    let original_bytes = serialized.len();
    let mut truncated = false;

    if max_response_bytes > 0 && original_bytes > max_response_bytes {
        truncated = true;
        let preview_budget = max_response_bytes.saturating_sub(256).max(64);
        let preview = truncate_utf8(&serialized, preview_budget);
        let mut obj = Map::new();
        obj.insert(
            "content".to_string(),
            Value::String(format!("{preview} {TRUNCATION_MARKER}")),
        );
        obj.insert("truncated".to_string(), Value::Bool(true));
        obj.insert("original_bytes".to_string(), json!(original_bytes));
        obj.insert("max_response_bytes".to_string(), json!(max_response_bytes));
        obj.insert("marker".to_string(), Value::String(TRUNCATION_MARKER.to_string()));
        scrubbed = Value::Object(obj);
    }

    (
        scrubbed,
        DlpReport {
            redacted_count,
            redacted_types: types.into_iter().collect(),
            truncated,
            original_bytes,
        },
    )
}

fn redact_value_recursive(
    value: &Value,
    count: &mut usize,
    types: &mut BTreeSet<String>,
) -> Value {
    match value {
        Value::String(s) => Value::String(redact_string(s, count, types)),
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|v| redact_value_recursive(v, count, types))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                out.insert(k.clone(), redact_value_recursive(v, count, types));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Scans a single string and replaces matched secrets with deterministic placeholders.
pub fn redact_string(input: &str, count: &mut usize, types: &mut BTreeSet<String>) -> String {
    let mut text = input.to_string();

    // Order matters: match PEM blocks and multi-part tokens first before generic env assignments.
    text = replace_pem_private_keys(&text, count, types);
    text = replace_aws_keys(&text, count, types);
    text = replace_github_tokens(&text, count, types);
    text = replace_prefixed_keys(&text, "sk_live_", "[REDACTED:STRIPE_KEY]", "STRIPE_KEY", count, types);
    text = replace_prefixed_keys(&text, "rzp_live_", "[REDACTED:RAZORPAY_KEY]", "RAZORPAY_KEY", count, types);
    text = replace_jwts(&text, count, types);
    text = replace_env_assignments(&text, count, types);

    text
}

fn replace_pem_private_keys(
    input: &str,
    count: &mut usize,
    types: &mut BTreeSet<String>,
) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    const BEGIN: &str = "-----BEGIN ";
    const END_PREFIX: &str = "-----END ";

    while let Some(pos) = rest.find(BEGIN) {
        let Some(prefix) = rest.get(..pos) else {
            break;
        };
        out.push_str(prefix);
        let Some(after_begin) = rest.get(pos + BEGIN.len()..) else {
            break;
        };
        if let Some(close_dashes) = after_begin.find("-----") {
            let header = after_begin.get(..close_dashes).unwrap_or("");
            if header.ends_with("PRIVATE KEY")
                && header
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c == ' ')
            {
                let after_header = after_begin.get(close_dashes + 5..).unwrap_or("");
                let end_marker = format!("{END_PREFIX}{header}-----");
                let consumed = if let Some(end_pos) = after_header.find(&end_marker) {
                    BEGIN.len() + close_dashes + 5 + end_pos + end_marker.len()
                } else {
                    BEGIN.len() + close_dashes + 5
                };
                out.push_str("[REDACTED:PRIVATE_KEY]");
                *count += 1;
                types.insert("PRIVATE_KEY".to_string());
                match rest.get(pos + consumed..) {
                    Some(next) => {
                        rest = next;
                        continue;
                    }
                    None => {
                        rest = "";
                        break;
                    }
                }
            }
        }
        out.push_str(BEGIN);
        rest = after_begin;
    }
    out.push_str(rest);
    out
}

fn replace_aws_keys(input: &str, count: &mut usize, types: &mut BTreeSet<String>) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < bytes.len() {
        let is_aws_match = bytes.get(i..i + 4) == Some(b"AKIA")
            && bytes
                .get(i + 4..i + 20)
                .is_some_and(|seg| seg.iter().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
            && !input
                .get(i + 20..)
                .and_then(|s| s.chars().next())
                .is_some_and(|c| c.is_ascii_alphanumeric())
            && (i == 0 || !bytes.get(i - 1).is_some_and(|b| b.is_ascii_alphanumeric()));

        if is_aws_match {
            out.push_str("[REDACTED:AWS_KEY]");
            *count += 1;
            types.insert("AWS_KEY".to_string());
            i += 20;
        } else {
            let Some(ch) = input.get(i..).and_then(|s| s.chars().next()) else {
                break;
            };
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn replace_github_tokens(input: &str, count: &mut usize, types: &mut BTreeSet<String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();

    while i < bytes.len() {
        let prev_is_alnum = i > 0 && bytes.get(i - 1).is_some_and(|b| b.is_ascii_alphanumeric());
        // ghp_[A-Za-z0-9]{36}
        if bytes.get(i..).is_some_and(|s| s.starts_with(b"ghp_")) && !prev_is_alnum {
            let rest = bytes.get(i + 4..).unwrap_or(&[]);
            let len = rest.iter().take_while(|b| b.is_ascii_alphanumeric()).count();
            if len == 36 {
                out.push_str("[REDACTED:GITHUB_TOKEN]");
                *count += 1;
                types.insert("GITHUB_TOKEN".to_string());
                i += 4 + len;
                continue;
            }
        }
        // github_pat_[A-Za-z0-9_]+
        if bytes.get(i..).is_some_and(|s| s.starts_with(b"github_pat_")) && !prev_is_alnum {
            let rest = bytes.get(i + 11..).unwrap_or(&[]);
            let len = rest
                .iter()
                .take_while(|b| b.is_ascii_alphanumeric() || **b == b'_')
                .count();
            if len >= 10 {
                out.push_str("[REDACTED:GITHUB_TOKEN]");
                *count += 1;
                types.insert("GITHUB_TOKEN".to_string());
                i += 11 + len;
                continue;
            }
        }
        let Some(ch) = input.get(i..).and_then(|s| s.chars().next()) else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_prefixed_keys(
    input: &str,
    prefix: &str,
    placeholder: &str,
    tag: &str,
    count: &mut usize,
    types: &mut BTreeSet<String>,
) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();
    let p_bytes = prefix.as_bytes();

    while i < bytes.len() {
        let prev_is_alnum = i > 0 && bytes.get(i - 1).is_some_and(|b| b.is_ascii_alphanumeric());
        if bytes.get(i..).is_some_and(|s| s.starts_with(p_bytes)) && !prev_is_alnum {
            let rest = bytes.get(i + p_bytes.len()..).unwrap_or(&[]);
            let len = rest.iter().take_while(|b| b.is_ascii_alphanumeric()).count();
            if len >= 6 {
                out.push_str(placeholder);
                *count += 1;
                types.insert(tag.to_string());
                i += p_bytes.len() + len;
                continue;
            }
        }
        let Some(ch) = input.get(i..).and_then(|s| s.chars().next()) else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_jwts(input: &str, count: &mut usize, types: &mut BTreeSet<String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();

    let is_b64url = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';

    while i < bytes.len() {
        let prev_is_b64 = i > 0 && bytes.get(i - 1).is_some_and(|b| is_b64url(*b));
        if bytes.get(i..).is_some_and(|s| s.starts_with(b"eyJ")) && !prev_is_b64 {
            let p1_len = bytes
                .get(i..)
                .unwrap_or(&[])
                .iter()
                .take_while(|b| is_b64url(**b))
                .count();
            let dot1 = i + p1_len;
            if p1_len >= 10
                && bytes.get(dot1) == Some(&b'.')
                && bytes.get(dot1 + 1..).is_some_and(|s| s.starts_with(b"eyJ"))
            {
                let p2_start = dot1 + 1;
                let p2_len = bytes
                    .get(p2_start..)
                    .unwrap_or(&[])
                    .iter()
                    .take_while(|b| is_b64url(**b))
                    .count();
                let dot2 = p2_start + p2_len;
                if p2_len >= 10 && bytes.get(dot2) == Some(&b'.') {
                    let p3_start = dot2 + 1;
                    let p3_len = bytes
                        .get(p3_start..)
                        .unwrap_or(&[])
                        .iter()
                        .take_while(|b| is_b64url(**b))
                        .count();
                    if p3_len >= 10 {
                        out.push_str("[REDACTED:JWT]");
                        *count += 1;
                        types.insert("JWT".to_string());
                        i = p3_start + p3_len;
                        continue;
                    }
                }
            }
        }
        let Some(ch) = input.get(i..).and_then(|s| s.chars().next()) else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_env_assignments(input: &str, count: &mut usize, types: &mut BTreeSet<String>) -> String {
    const KEYS: &[&str] = &["API_KEY", "SECRET", "PASSWORD", "TOKEN"];
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();

    while i < bytes.len() {
        let mut matched = false;
        // Require start-of-string or non-alphanumeric boundary before key (allow prefixes like STRIPE_API_KEY)
        for key in KEYS {
            if bytes.get(i..).is_some_and(|s| s.starts_with(key.as_bytes())) {
                let after_key = i + key.len();
                let mut cursor = after_key;
                while bytes
                    .get(cursor)
                    .is_some_and(|b| *b == b' ' || *b == b'\t')
                {
                    cursor += 1;
                }
                if bytes.get(cursor) == Some(&b'=') {
                    cursor += 1;
                    while bytes
                        .get(cursor)
                        .is_some_and(|b| *b == b' ' || *b == b'\t')
                    {
                        cursor += 1;
                    }
                    let val_start = cursor;
                    while bytes.get(cursor).is_some_and(|b| !b.is_ascii_whitespace()) {
                        cursor += 1;
                    }
                    if let (Some(val_slice), Some(prefix_slice)) =
                        (input.get(val_start..cursor), input.get(i..val_start))
                        && !val_slice.is_empty()
                        && !val_slice.starts_with("[REDACTED:")
                    {
                        out.push_str(prefix_slice);
                        out.push_str("[REDACTED:ENV_SECRET]");
                        *count += 1;
                        types.insert("ENV_SECRET".to_string());
                        i = cursor;
                        matched = true;
                        break;
                    }
                }
            }
        }
        if !matched {
            let Some(ch) = input.get(i..).and_then(|s| s.chars().next()) else {
                break;
            };
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.get(..end).unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacts_aws_stripe_github_jwt_pem_and_env_secrets() {
        let fake_aws = ["AKIA", "IOSFODNN7EXAMPLE"].concat();
        let fake_stripe = ["sk_live_", "51H9xFakeSecretValue123"].concat();
        let fake_rzp = ["rzp_live_", "FakeRazorpayKey99"].concat();
        let fake_ghp = format!("ghp_{}", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
        let fake_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzQyIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
        let fake_pem = ["-----BEGIN ", "RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END ", "RSA PRIVATE KEY-----"].concat();

        let payload = json!({
            "aws": fake_aws,
            "stripe": fake_stripe,
            "razorpay": fake_rzp,
            "github": fake_ghp,
            "jwt": fake_jwt,
            "pem": fake_pem,
            "env_line": "API_KEY=supersecretvalue123",
            "safe": "hello world"
        });

        let (scrubbed, report) = scrub_response_value(&payload, true, DEFAULT_MAX_RESPONSE_BYTES);
        assert_eq!(report.redacted_count, 7);
        assert!(!report.truncated);
        assert_eq!(scrubbed["aws"], json!("[REDACTED:AWS_KEY]"));
        assert_eq!(scrubbed["stripe"], json!("[REDACTED:STRIPE_KEY]"));
        assert_eq!(scrubbed["razorpay"], json!("[REDACTED:RAZORPAY_KEY]"));
        assert_eq!(scrubbed["github"], json!("[REDACTED:GITHUB_TOKEN]"));
        assert_eq!(scrubbed["jwt"], json!("[REDACTED:JWT]"));
        assert_eq!(scrubbed["pem"], json!("[REDACTED:PRIVATE_KEY]"));
        assert_eq!(scrubbed["env_line"], json!("API_KEY=[REDACTED:ENV_SECRET]"));
        assert_eq!(scrubbed["safe"], json!("hello world"));
    }

    #[test]
    fn truncates_oversized_response_payloads() {
        let large = json!({ "data": "x".repeat(4000) });
        let (scrubbed, report) = scrub_response_value(&large, true, 512);
        assert!(report.truncated);
        assert!(report.original_bytes > 4000);
        assert_eq!(scrubbed["truncated"], json!(true));
        assert!(
            scrubbed["content"]
                .as_str()
                .unwrap()
                .contains(TRUNCATION_MARKER)
        );
    }
}
