use crate::{Call, safe_id};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Initialization {
    pub commands: Vec<Call>,
    #[serde(default = "timeout")]
    pub timeout_ms: u64,
}
fn timeout() -> u64 {
    300000
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceVolume {
    pub id: String,
    #[serde(default)]
    pub read_only: bool,
}
pub fn validate(value: &Value) -> Result<()> {
    if let Some(init) = value.get("initialization") {
        let init: Initialization = serde_json::from_value(init.clone())?;
        ensure!(
            init.commands.len() <= 16 && (1000..=300000).contains(&init.timeout_ms),
            "initialization bounds"
        );
        ensure!(
            serde_json::to_vec(&init)?.len() <= 1048576,
            "initialization too large"
        );
        for call in init.commands {
            call.validate()?;
            ensure!(
                call.kind == "exec" && !call.background,
                "initialization requires foreground commands"
            );
        }
    }
    if let Some(volume) = value.get("workspace_volume") {
        let mount: WorkspaceVolume = serde_json::from_value(volume.clone())?;
        ensure!(safe_id(&mount.id), "invalid volume ID");
        ensure!(
            value.get("workspace_source").is_none(),
            "persistent workspaces cannot be reseeded"
        );
        ensure!(
            !(mount.read_only && value.get("initialization").is_some()),
            "read-only workspaces cannot be initialized"
        );
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
pub struct VolumeTask {
    pub id: String,
    pub project: String,
    pub manager: String,
    pub revision: i64,
    pub generation: i64,
    pub action: String,
    pub capacity_gib: f64,
    pub native: Option<String>,
    pub native_uid: Option<String>,
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn initialization_cannot_hide_background_or_unknown_work() {
        for q in [
            json!({"initialization":{"commands":[{"type":"exec","argv":["sh"],"background":true}]}}),
            json!({"initialization":{"commands":[{"type":"files.write","path":"a","text":"b"}]}}),
            json!({"initialization":{"commands":[],"timeout_ms":0}}),
            json!({"initialization":{"commands":[],"unknown":true}}),
        ] {
            assert!(validate(&q).is_err(), "{q}")
        }
    }
    #[test]
    fn persistent_workspace_is_not_reseeded_or_initialized_readonly() {
        for q in [
            json!({"workspace_volume":{"id":"v"},"workspace_source":{"kind":"git","source_id":"s"}}),
            json!({"workspace_volume":{"id":"v","read_only":true},"initialization":{"commands":[]}}),
            json!({"workspace_volume":{"id":"../v"}}),
        ] {
            assert!(validate(&q).is_err())
        }
        assert!(validate(&json!({"workspace_volume":{"id":"v"}})).is_ok());
    }
}
