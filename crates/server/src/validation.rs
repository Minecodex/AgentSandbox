use crate::base::{Api, Problem};
use serde_json::Value;
use std::collections::BTreeSet;
pub fn project(value: &Value) -> Api<()> {
    let map = value.as_object().ok_or_else(Problem::bad)?;
    if map.keys().any(|k| {
        ![
            "manager_ids",
            "owner",
            "description",
            "default_manager_id",
            "default_runtime",
            "parallel",
            "quota",
            "resources",
            "ttl_minutes",
            "image",
            "storage_bytes",
            "file_limit_bytes",
            "required_evidence",
            "network",
            "ssh",
            "envs",
            "stream_parallel",
            "persistent_storage_gib",
        ]
        .contains(&k.as_str())
    }) {
        return Err(Problem::bad());
    }
    for (key, limit) in [("owner", 80), ("description", 240)] {
        if map
            .get(key)
            .is_some_and(|v| v.as_str().is_none_or(|s| s.chars().count() > limit))
        {
            return Err(Problem::bad());
        }
    }
    if let Some(v) = map.get("manager_ids") {
        let ids = v.as_array().ok_or_else(Problem::bad)?;
        let mut seen = BTreeSet::new();
        if ids.iter().any(|x| {
            !x.as_str()
                .is_some_and(|s| asb_protocol::safe_id(s) && seen.insert(s))
        }) {
            return Err(Problem::bad());
        }
        if value["default_manager_id"]
            .as_str()
            .is_some_and(|id| !seen.contains(id))
        {
            return Err(Problem::bad());
        }
    }
    if let Some(envs) = map.get("envs") {
        let vars = serde_json::from_value(envs.clone()).map_err(|_| Problem::bad())?;
        if !asb_protocol::valid_envs(&vars) {
            return Err(Problem::bad());
        }
    }
    if let Some(ssh) = map.get("ssh") {
        if !ssh.is_object()
            || ["host", "credential_ref", "trust_ref"].iter().any(|key| {
                !ssh[*key].as_str().is_some_and(|s| {
                    !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control)
                })
            })
        {
            return Err(Problem::bad());
        }
    }
    for (k, min, max) in [
        ("parallel", 1, 65536),
        ("stream_parallel", 1, 256),
        ("persistent_storage_gib", 1, 1048576),
        ("ttl_minutes", 1, 1440),
        ("storage_bytes", 1, i64::MAX),
        ("file_limit_bytes", 1, 256 << 20),
    ] {
        if map
            .get(k)
            .is_some_and(|v| v.as_i64().is_none_or(|n| n < min || n > max))
        {
            return Err(Problem::bad());
        }
    }
    for k in ["quota", "resources"] {
        if let Some(v) = map.get(k) {
            if !v.is_object()
                || ["cpu", "memory_gib", "disk_gib"]
                    .iter()
                    .any(|q| v[*q].as_f64().is_none_or(|n| n <= 0. || !n.is_finite()))
            {
                return Err(Problem::bad());
            }
        }
    }
    if let Some(required) = map.get("required_evidence") {
        if !required.as_array().is_some_and(|v| {
            v.iter()
                .all(|i| i == "workspace_diff" || i == "egress_destination")
        }) {
            return Err(Problem::bad());
        }
    }
    asb_protocol::network::intersection(&value["network"], &Value::Null)
        .map_err(|_| Problem::bad())?;
    Ok(())
}
pub fn manager(config: &Value) -> Api<()> {
    if config
        .get("node_stats_proxy")
        .is_some_and(|v| !v.is_boolean())
    {
        return Err(Problem::bad());
    }
    if config
        .get("node_stats_concurrency")
        .is_some_and(|v| v.as_u64().is_none_or(|n| !(1..=4).contains(&n)))
    {
        return Err(Problem::bad());
    }
    let fields = config.as_object().ok_or_else(Problem::bad)?;
    if fields.keys().any(|k| {
        ![
            "endpoint",
            "namespace",
            "context",
            "handlers",
            "network",
            "switch",
            "provider",
            "node_stats_proxy",
            "node_stats_concurrency",
            "probe_image",
            "guest_image",
            "storage_class",
        ]
        .contains(&k.as_str())
    }) {
        return Err(Problem::bad());
    }
    if fields.iter().any(|(k, v)| {
        if matches!(k.as_str(), "node_stats_proxy" | "node_stats_concurrency") {
            false
        } else if k == "handlers" {
            !v.as_object().is_some_and(|m| {
                m.iter().all(|(k, v)| {
                    matches!(k.as_str(), "gvisor" | "kata")
                        && v.as_str().is_some_and(asb_protocol::safe_id)
                })
            })
        } else {
            !v.as_str().is_some_and(|s| {
                s.len() <= 2048 && !s.contains("PRIVATE KEY") && !s.chars().any(char::is_control)
            })
        }
    }) {
        return Err(Problem::bad());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn credentials_are_never_stored_in_manager_configuration() {
        assert!(manager(&json!({"client_key":"secret"})).is_err());
        assert!(manager(&json!({"handlers":{"kata":"kata-qemu"}})).is_ok());
    }
    #[test]
    fn typed_node_metrics_options_are_validated_before_persistence() {
        assert!(manager(&json!({"endpoint":"https://kubernetes.default.svc","node_stats_proxy":true,"node_stats_concurrency":2})).is_ok());
        assert!(manager(&json!({"node_stats_proxy":false})).is_ok());
        for value in [
            json!({"node_stats_proxy":"true"}),
            json!({"node_stats_concurrency":0}),
            json!({"node_stats_concurrency":5}),
            json!({"node_stats_concurrency":"2"}),
        ] {
            assert!(manager(&value).is_err());
        }
    }
    #[test]
    fn invalid_quota_or_foreign_default_is_rejected() {
        assert!(project(&json!({"parallel":-1})).is_err());
        assert!(project(&json!({"manager_ids":["a"],"default_manager_id":"b"})).is_err());
    }
}
