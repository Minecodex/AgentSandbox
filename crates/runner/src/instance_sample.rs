use crate::{
    Runner,
    config::{read, save},
};
use anyhow::Result;
use asb_protocol::Dispatch;
use serde_json::{Value, json};
impl Runner {
    pub(super) async fn sample_instance(&self, d: &Dispatch) -> Result<Value> {
        if d.payload["env_state"] != "running" {
            return Ok(json!({"state":"inactive","native":d.native}));
        }
        let scope = match d.spec["runtime"].as_str() {
            Some("docker" | "kubernetes" | "gvisor" | "kata") => "container",
            Some("local") => "workstation",
            Some("ssh") if self.c.options["resident"] != true => "ssh_uninstrumented",
            _ => "guest",
        };
        let mut v = if scope == "ssh_uninstrumented" {
            json!({"scope":scope,"memory_used_bytes":null,"memory_total_bytes":null,"disk":null})
        } else {
            self.rpc(d, &json!({"action":"metrics","scope":scope}))
                .await?
        };
        let path = self.c.dir(&d.sandbox)?.join("last-sample");
        let prior = read(&path).unwrap_or(Value::Null);
        let at = chrono::Utc::now().timestamp_micros();
        let elapsed = prior["timestamp_usec"]
            .as_i64()
            .and_then(|old| at.checked_sub(old))
            .filter(|n| *n > 0);
        let delta = |k: &str| {
            v[k].as_u64()
                .zip(prior[k].as_u64())
                .and_then(|(n, old)| n.checked_sub(old))
        };
        let cores = delta("cpu_usage_usec")
            .zip(elapsed)
            .map(|(u, e)| u as f64 / e as f64);
        let percent = if scope == "container" {
            cores
                .zip(d.spec["resources"]["cpu"].as_f64())
                .filter(|(_, limit)| *limit > 0.)
                .map(|(n, limit)| 100. * n / limit)
        } else {
            delta("cpu_total_ticks")
                .zip(delta("cpu_idle_ticks"))
                .filter(|(total, _)| *total > 0)
                .map(|(total, idle)| 100. * total.saturating_sub(idle) as f64 / total as f64)
        };
        v["timestamp_usec"] = json!(at);
        save(&path, &v)?;
        v["cpu_cores"] = json!(cores);
        v["cpu_percent"] = json!(percent);
        v["cpu_denominator"] = json!(if scope == "container" {
            "requested_vcpu"
        } else {
            "observed_system"
        });
        v["sampled_at"] = json!(asb_protocol::now());
        Ok(json!({"state":"sample","native":d.native,"sample":v}))
    }
}
