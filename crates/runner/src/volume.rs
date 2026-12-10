use crate::{Runner, docker::Docker, kubernetes::Kubernetes};
use anyhow::{Context, Result, ensure};
use asb_protocol::{Dispatch, runtime::VolumeTask};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
impl Runner {
    pub(crate) async fn volumes(self, revision: i64) {
        loop {
            let action = async {
                let r: Value = self
                    .client
                    .post(self.url("/volumes"))
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?;
                if r["task"].is_null() {
                    return Ok(false);
                }
                let q: VolumeTask = serde_json::from_value(r["task"].clone())?;
                ensure!(q.revision == revision, "volume manager revision mismatch");
                let result = match self.c.kind.as_str() {
                    "docker" => {
                        self.docker
                            .as_ref()
                            .unwrap()
                            .volume(
                                &q,
                                self.c.options["owner_tag"].as_str().unwrap_or(&self.c.id),
                            )
                            .await
                    }
                    "kubernetes" => Kubernetes::new(&self.c).volume(&q).await,
                    _ => anyhow::bail!("native volumes unsupported"),
                };
                let result = result.unwrap_or_else(|e| {
                    eprintln!("volume {}: {e}", q.id);
                    json!({"state":"retry"})
                });
                self.client
                    .post(self.url(&format!("/volumes/{}", q.id)))
                    .json(&json!({"generation":q.generation,"result":result}))
                    .send()
                    .await?
                    .error_for_status()?;
                Ok::<_, anyhow::Error>(true)
            }
            .await;
            tokio::time::sleep(std::time::Duration::from_millis(
                if matches!(action, Ok(true)) { 50 } else { 750 },
            ))
            .await;
        }
    }
}
impl Docker {
    async fn volume_object(&self, name: &str) -> Result<Option<Value>> {
        ensure!(asb_protocol::safe_id(name), "invalid volume name");
        let response = self
            .http(Method::GET, &format!("/volumes/{name}"), None)
            .await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(response.error_for_status()?.json().await?))
    }
    fn check_volume(
        v: &Value,
        id: &str,
        project: &str,
        manager: &str,
        uid: Option<&str>,
    ) -> Result<()> {
        ensure!(
            v["Labels"]["agentsandbox.volume"] == id
                && v["Labels"]["agentsandbox.project"] == project
                && v["Labels"]["agentsandbox.manager"] == manager,
            "volume ownership mismatch"
        );
        if let Some(uid) = uid {
            ensure!(
                v["CreatedAt"].as_str() == Some(uid),
                "original Docker volume replaced"
            );
        }
        Ok(())
    }
    pub(crate) async fn volume(&self, q: &VolumeTask, owner: &str) -> Result<Value> {
        let name = q
            .native
            .clone()
            .unwrap_or_else(|| format!("asb-vol-{}", q.id));
        let existing = self.volume_object(&name).await?;
        if q.action == "delete" {
            if let Some(v) = existing {
                Self::check_volume(&v, &q.id, &q.project, &q.manager, q.native_uid.as_deref())?;
                self.value(Method::DELETE, &format!("/volumes/{name}"), None)
                    .await?;
            }
            return Ok(json!({"state":"deleted"}));
        }
        let v = if let Some(v) = existing {
            v
        } else {
            self.value(Method::POST,"/volumes/create",Some(json!({"Name":name,"Driver":"local","Labels":{"agentsandbox.volume":q.id,"agentsandbox.project":q.project,"agentsandbox.manager":q.manager,"agentsandbox.owner":owner}}))).await?
        };
        Self::check_volume(&v, &q.id, &q.project, &q.manager, None)?;
        Ok(json!({"state":"ready","native":name,"native_uid":v["CreatedAt"]}))
    }
    pub(crate) async fn verify_volume(&self, d: &Dispatch) -> Result<()> {
        let b = &d.spec["volume_binding"];
        if b.is_null() {
            return Ok(());
        }
        let v = self
            .volume_object(b["native"].as_str().context("volume binding")?)
            .await?
            .context("original volume missing")?;
        Self::check_volume(
            &v,
            b["id"].as_str().context("volume ID")?,
            &d.project,
            &d.manager,
            b["native_uid"].as_str(),
        )
    }
}
impl Kubernetes<'_> {
    async fn volume_object(&self, name: &str) -> Result<Option<Value>> {
        ensure!(asb_protocol::safe_id(name), "invalid PVC name");
        let bytes = self
            .call(
                &["get", "pvc", name, "--ignore-not-found", "-o", "json"],
                None,
            )
            .await?;
        if bytes.is_empty() {
            Ok(None)
        } else {
            Ok(Some(serde_json::from_slice(&bytes)?))
        }
    }
    fn check_volume(
        v: &Value,
        id: &str,
        project: &str,
        manager: &str,
        uid: Option<&str>,
    ) -> Result<()> {
        ensure!(
            v["metadata"]["labels"]["agentsandbox-volume"] == id
                && v["metadata"]["labels"]["agentsandbox-project"] == project
                && v["metadata"]["labels"]["agentsandbox-manager"] == manager,
            "PVC ownership mismatch"
        );
        if let Some(uid) = uid {
            ensure!(
                v["metadata"]["uid"].as_str() == Some(uid),
                "original PVC replaced"
            );
        }
        Ok(())
    }
    pub(crate) async fn volume(&self, q: &VolumeTask) -> Result<Value> {
        let name = q
            .native
            .clone()
            .unwrap_or_else(|| format!("asb-vol-{}", q.id));
        let existing = self.volume_object(&name).await?;
        if q.action == "delete" {
            if let Some(v) = existing {
                Self::check_volume(&v, &q.id, &q.project, &q.manager, q.native_uid.as_deref())?;
                self.call(&["delete", "pvc", &name, "--wait=false"], None)
                    .await?;
                return Ok(json!({"state":"retry"}));
            }
            return Ok(json!({"state":"deleted"}));
        }
        let v = if let Some(v) = existing {
            v
        } else {
            let mut v = json!({"apiVersion":"v1","kind":"PersistentVolumeClaim","metadata":{"name":name,"labels":{"agentsandbox-volume":q.id,"agentsandbox-project":q.project,"agentsandbox-manager":q.manager}},"spec":{"accessModes":["ReadWriteOnce"],"resources":{"requests":{"storage":format!("{}Mi",(q.capacity_gib*1024.).ceil()as u64)}}}});
            if let Some(class) = self.storage_class() {
                v["spec"]["storageClassName"] = json!(class);
            }
            serde_json::from_slice(
                &self
                    .call(
                        &["create", "-f", "-", "-o", "json"],
                        Some(serde_json::to_vec(&v)?),
                    )
                    .await?,
            )?
        };
        Self::check_volume(&v, &q.id, &q.project, &q.manager, None)?;
        Ok(json!({"state":"ready","native":name,"native_uid":v["metadata"]["uid"]}))
    }
    pub(crate) async fn verify_volume(&self, d: &Dispatch) -> Result<()> {
        let b = &d.spec["volume_binding"];
        if b.is_null() {
            return Ok(());
        }
        let v = self
            .volume_object(b["native"].as_str().context("PVC binding")?)
            .await?
            .context("original PVC missing")?;
        Self::check_volume(
            &v,
            b["id"].as_str().context("volume ID")?,
            &d.project,
            &d.manager,
            b["native_uid"].as_str(),
        )
    }
}
