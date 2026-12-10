use crate::{
    Runner,
    config::{read, save},
};
use anyhow::Result;
use asb_protocol::{Dispatch, Job, runtime::Initialization};
use serde_json::{Value, json};
impl Runner {
    pub(crate) fn clear_initialization_cache(&self, d: &Dispatch) -> Result<()> {
        let dir = self.c.dir(&d.sandbox)?;
        for index in 0..16 {
            let path = dir.join(format!("init-{}-{index}", d.sandbox));
            if path.is_file() {
                std::fs::remove_file(path)?;
            }
        }
        let path = dir.join("binding");
        if path.is_file() {
            let mut binding = read(&path)?;
            if let Some(receipt) = binding["receipt"].as_object_mut() {
                receipt.remove("initialization");
            }
            save(&path, &binding)?;
        }
        Ok(())
    }
    pub(crate) async fn initialize(&self, d: &Dispatch) -> Result<Value> {
        let Some(init) = d.spec.get("initialization") else {
            return Ok(json!({"state":"ready","steps":[]}));
        };
        let init: Initialization = serde_json::from_value(init.clone())?;
        let mut steps = vec![];
        for (index, mut call) in init.commands.into_iter().enumerate() {
            let id = format!("init-{}-{index}", d.sandbox);
            let path = self.c.dir(&d.sandbox)?.join(&id);
            let command =
                json!({"type":"exec","argv":call.argv,"command":call.command,"cwd":call.cwd});
            let result = if path.exists() {
                read(&path)?
            } else {
                let inherited: std::collections::BTreeMap<String, String> =
                    serde_json::from_value(d.spec.get("envs").cloned().unwrap_or(json!({})))?;
                for (k, v) in inherited {
                    call.envs.entry(k).or_insert(v);
                }
                let job = Job {
                    id: id.clone(),
                    call,
                    outputs: vec![],
                    timeout_ms: Some(init.timeout_ms),
                    capture_diff: true,
                    output_limit: 4 << 20,
                };
                let r = self.rpc(d, &json!({"action":"start","job":job})).await?;
                let r = if matches!(r["state"].as_str(), Some("starting" | "running")) {
                    self.rpc(d, &json!({"action":"status","id":id})).await?
                } else {
                    r
                };
                if matches!(
                    r["state"].as_str(),
                    Some("succeeded" | "failed" | "error" | "cancelled")
                ) {
                    save(&path, &r)?;
                }
                r
            };
            steps.push(json!({"index":index,"command_id":id,"command":command,"receipt":result}));
            if steps.last().unwrap()["receipt"]["state"] != "succeeded" {
                let state = if matches!(
                    steps.last().unwrap()["receipt"]["state"].as_str(),
                    Some("failed" | "error" | "cancelled")
                ) {
                    "failed"
                } else {
                    "running"
                };
                return Ok(json!({"state":state,"steps":steps}));
            }
        }
        Ok(json!({"state":"ready","steps":steps}))
    }
}
