use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// Recursively canonicalizes a JSON value by sorting all object keys lexicographically.
pub fn canonicalize_json(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.cmp(b));
            let mut sorted = Map::with_capacity(entries.len());
            for (k, v) in entries {
                sorted.insert(k.clone(), canonicalize_json(v));
            }
            Value::Object(sorted)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonicalize_json).collect()),
        other => other.clone(),
    }
}

/// Serializes a JSON value into compact canonical form with lexicographically sorted keys.
pub fn canonical_json_string(value: &Value) -> String {
    let canonical = canonicalize_json(value);
    serde_json::to_string(&canonical).unwrap_or_else(|_| "null".to_string())
}

/// Computes lowercase hex SHA-256 of arbitrary bytes.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Computes lowercase hex SHA-256 of the canonical JSON serialization of `value`.
pub fn canonical_sha256_hex(value: &Value) -> String {
    let serialized = canonical_json_string(value);
    sha256_hex(serialized.as_bytes())
}

/// Extracts a nested JSON value using JSONPath-style notation (e.g. `$.request.id` or `$.before.rows[0].tier`).
pub fn extract_json_path(root: &Value, path: &str) -> Option<Value> {
    let trimmed = path.trim();
    if trimmed == "$" {
        return Some(root.clone());
    }
    let remainder = trimmed
        .strip_prefix("$.")
        .or_else(|| trimmed.strip_prefix('$'))
        .unwrap_or(trimmed);
    if remainder.is_empty() {
        return Some(root.clone());
    }

    let mut current = root;
    for segment in remainder.split('.') {
        if segment.is_empty() {
            continue;
        }
        if let Some((field, bracket_part)) = segment.split_once('[') {
            if !field.is_empty() {
                current = current.get(field)?;
            }
            let idx_str = bracket_part.strip_suffix(']')?;
            let idx: usize = idx_str.parse().ok()?;
            current = current.get(idx)?;
        } else {
            current = current.get(segment)?;
        }
    }
    Some(current.clone())
}

/// Renders a template string such as `postgres:{table}:{id}` using fields from a JSON object.
pub fn render_template(template: &str, args: &Value) -> String {
    let mut out = String::with_capacity(template.len());
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '{' {
            let mut key = String::new();
            let mut closed = false;
            for inner in chars.by_ref() {
                if inner == '}' {
                    closed = true;
                    break;
                }
                key.push(inner);
            }
            if !closed {
                out.push('{');
                out.push_str(&key);
                break;
            }
            let val = if key.starts_with('$') {
                extract_json_path(args, &key)
            } else {
                extract_json_path(args, &format!("$.{key}"))
            };
            match val {
                Some(Value::String(s)) => out.push_str(&s),
                Some(Value::Number(n)) => out.push_str(&n.to_string()),
                Some(Value::Bool(b)) => out.push_str(&b.to_string()),
                Some(other) if !other.is_null() => out.push_str(&canonical_json_string(&other)),
                _ => out.push_str("unknown"),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_hash_is_key_order_independent() {
        let a = json!({ "b": 1, "a": { "y": 2, "x": 3 } });
        let b = json!({ "a": { "x": 3, "y": 2 }, "b": 1 });
        assert_eq!(canonical_json_string(&a), canonical_json_string(&b));
        assert_eq!(canonical_sha256_hex(&a), canonical_sha256_hex(&b));
    }

    #[test]
    fn json_path_extracts_nested_and_array_values() {
        let doc = json!({
            "request": { "table": "customers", "id": "cust_42" },
            "before": { "rows": [{ "tier": "pro" }] }
        });
        assert_eq!(
            extract_json_path(&doc, "$.request.table"),
            Some(json!("customers"))
        );
        assert_eq!(
            extract_json_path(&doc, "$.before.rows[0].tier"),
            Some(json!("pro"))
        );
        assert_eq!(extract_json_path(&doc, "$.missing.field"), None);
    }

    #[test]
    fn render_template_interpolates_fields() {
        let args = json!({ "table": "customers", "id": "cust_42" });
        assert_eq!(
            render_template("postgres:{table}:{id}", &args),
            "postgres:customers:cust_42"
        );
    }
}
