use crate::{Runner, config::read, hosts, kubernetes::Kubernetes, vms};
use anyhow::{Context, Result, ensure};
use asb_protocol::Dispatch;
use serde_json::{Value, json};
impl Runner {
    pub async fn allocation(&self, d: &Dispatch) -> Result<Option<String>> {
        match self.c.kind.as_str() {
            "docker" => self.docker.as_ref().unwrap().probe_id(d).await,
            "kubernetes" => Kubernetes::new(&self.c).probe_id(d).await,
            "firecracker" => {
                let file = self.c.dir(&d.sandbox)?.join("vmm.json");
                if !file.exists() {
                    return Ok(None);
                }
                let v = read(&file)?;
                ensure!(
                    v["id"] == d.sandbox && v["pid"].is_i64(),
                    "unconfirmed jailer identity"
                );
                Ok(Some(d.sandbox.clone()))
            }
            "windows" => vms::allocation(&self.c, d).await,
            "local" | "ssh" => Ok(Some(d.sandbox.clone())),
            _ => anyhow::bail!("unsupported driver"),
        }
    }
    pub async fn admission_proof(&self, d: &Dispatch) -> Result<()> {
        if d.spec["runtime"] == "ssh" {
            hosts::target(&self.c, d)?;
        }
        if matches!(self.c.kind.as_str(), "windows" | "firecracker") {
            let alias = d.spec["artifact"]["ref"].as_str().context("image ref")?;
            ensure!(
                self.c.options["templates"].get(alias).is_some(),
                "image was not imported into this manager"
            );
        }
        Ok(())
    }
    fn placement_times(&self, d: &Dispatch, receipt: &mut Value) -> Result<()> {
        let path = self.c.dir(&d.sandbox)?.join("placement-times");
        let mut times = if path.exists() {
            read(&path)?
        } else {
            json!({"object_created_at":asb_protocol::now()})
        };
        if receipt["state"] == "ready" && times["ready_at"].is_null() {
            times["ready_at"] = json!(asb_protocol::now());
        }
        crate::config::save(&path, &times)?;
        receipt["object_created_at"] = times["object_created_at"].clone();
        receipt["ready_at"] = times["ready_at"].clone();
        Ok(())
    }
    pub async fn create_receipt(&self, d: &Dispatch) -> Result<Value> {
        let dir = self.c.dir(&d.sandbox)?;
        let marker = dir.join("create-intent");
        let allocated = dir.join("allocated");
        if let Err(e) = self.admission_proof(d).await {
            return Ok(json!({"state":"rejected","message":e.to_string()}));
        }
        if d.payload["env_state"] == "draining" {
            return Ok(match self.allocation(d).await? {
                Some(id) => {
                    crate::config::save(
                        &allocated,
                        &json!({"id":id,"project":d.project,"manager":d.manager,"revision":d.revision}),
                    )?;
                    json!({"state":"allocated","native":id,"node":self.c.id})
                }
                None => json!({"state":"absent"}),
            });
        }
        if marker.exists() || d.generation > 1 {
            // The Provider may have launched successfully while its response was lost. Never recreate an
            // acknowledged or uncertain external object merely because a retry can no longer see it.
            if self.allocation(d).await?.is_none() {
                return Ok(json!({"state":"retry","reason":"original_allocation_unconfirmed"}));
            }
        } else {
            crate::config::save(
                &marker,
                &json!({"sandbox_id":d.sandbox,"revision":d.revision}),
            )?;
        }
        match self.create(d).await {
            Ok(mut v) => {
                self.placement_times(d, &mut v)?;
                Ok(v)
            }
            Err(e) => {
                if matches!(self.c.kind.as_str(), "ssh" | "local") {
                    return Ok(json!({"state":"rejected","message":e.to_string()}));
                }
                if let Some(id) = self.allocation(d).await? {
                    crate::config::save(
                        &allocated,
                        &json!({"id":id,"project":d.project,"manager":d.manager,"revision":d.revision}),
                    )?;
                    let mut v = json!({"state":"allocated","native":id,"node":self.c.id,"reason":"guest_pending"});
                    self.placement_times(d, &mut v)?;
                    Ok(v)
                } else if e.downcast_ref::<crate::docker::Rejected>().is_some()
                    || (self.c.kind == "kubernetes"
                        && [
                            "(Forbidden)",
                            "(Invalid)",
                            "(BadRequest)",
                            "is invalid:",
                            "exceeded quota",
                        ]
                        .iter()
                        .any(|reason| e.to_string().contains(reason)))
                {
                    Ok(json!({"state":"rejected","message":e.to_string()}))
                } else {
                    Err(e)
                }
            }
        }
    }
}
