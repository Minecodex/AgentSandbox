use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeSet;
fn names(v: &Value) -> Result<Option<BTreeSet<String>>> {
    match v.get("mode").and_then(Value::as_str) {
        None if v.is_null() => Ok(None),
        Some("inherit") => Ok(None),
        Some("deny") => Ok(Some(BTreeSet::new())),
        Some("allowlist") => {
            let entries = v["hosts"]
                .as_array()
                .ok_or_else(|| anyhow::anyhow!("hosts required"))?;
            ensure!(
                !entries.is_empty() && entries.len() <= 128,
                "invalid allowlist"
            );
            let mut names = BTreeSet::new();
            for v in entries {
                let h = v.as_str().unwrap_or("").to_ascii_lowercase();
                ensure!(
                    h.len() <= 253
                        && h.contains('.')
                        && h.split('.').all(|l| !l.is_empty()
                            && l.len() <= 63
                            && !l.starts_with('-')
                            && !l.ends_with('-')
                            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
                    "invalid hostname"
                );
                names.insert(h);
            }
            Ok(Some(names))
        }
        _ => anyhow::bail!("invalid network policy"),
    }
}
pub fn intersection(a: &Value, b: &Value) -> Result<Value> {
    let a = names(a)?;
    let b = names(b)?;
    let v = match (a, b) {
        (None, v) | (v, None) => v,
        (Some(a), Some(b)) => Some(a.intersection(&b).cloned().collect()),
    };
    Ok(match v {
        None => json!({"mode":"inherit"}),
        Some(set) if set.is_empty() => json!({"mode":"deny"}),
        Some(set) => json!({"mode":"allowlist","hosts":set}),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn floor() {
        let a = json!({"mode":"allowlist","hosts":["one.test","two.test"]});
        let b = json!({"mode":"allowlist","hosts":["two.test","three.test"]});
        assert_eq!(
            intersection(&a, &b).unwrap(),
            json!({"mode":"allowlist","hosts":["two.test"]})
        );
        assert_eq!(intersection(&a, &json!({"mode":"inherit"})).unwrap(), a);
    }
}
