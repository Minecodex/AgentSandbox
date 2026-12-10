use crate::{Runner, kubernetes::Kubernetes, probe};
use anyhow::{Context, Result, ensure};
use asb_protocol::Dispatch;
use serde_json::{Value, json};
use std::time::Duration;
/// Run a short-lived workload through the selected native handler, verify its guest, then remove that exact object.
impl Runner {
    async fn probe_workspace(&self, mut d: Dispatch, checks: &[(String, bool)]) -> Result<()> {
        let k = Kubernetes::new(&self.c);
        let mut outcome = Err(anyhow::anyhow!("probe guest did not become ready"));
        for _ in 0..25 {
            match self.create(&d).await {
                Ok(r) => {
                    d.native = r["native"].as_str().map(str::to_owned);
                    outcome = async {
                        for (address, wanted) in checks {
                            let v = self
                                .rpc(&d, &json!({"action":"dial","address":address}))
                                .await?;
                            ensure!(
                                v["reachable"].as_bool() == Some(*wanted),
                                "network policy verification failed"
                            );
                        }
                        Ok(())
                    }
                    .await;
                    break;
                }
                Err(e) => {
                    outcome = Err(e);
                    tokio::time::sleep(Duration::from_millis(400)).await;
                }
            }
        }
        if d.native.is_none() {
            d.native = if let Some(api) = &self.docker {
                api.probe_id(&d).await?
            } else {
                k.probe_id(&d).await?
            };
        }
        if d.native.is_some() {
            let mut clean = false;
            for _ in 0..16 {
                let r = if let Some(api) = &self.docker {
                    api.release(&d).await
                } else {
                    k.release(&d).await
                };
                if r.is_ok() {
                    clean = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            ensure!(clean, "probe cleanup pending");
        }
        outcome
    }
    pub async fn check_handler(&self, runtime: &str, node: Option<&str>) -> bool {
        let mut d = probe(&self.c, runtime);
        if let Some(node) = node {
            d.spec["node_id"] = json!(node);
        }
        self.probe_workspace(d, &[]).await.is_ok()
    }
    pub async fn network_proof(&self) -> (bool, bool) {
        if self.c.kind != "kubernetes" {
            return (
                matches!(self.c.kind.as_str(), "docker" | "firecracker"),
                false,
            );
        }
        let v = &self.c.options["network_canary"];
        let Some(allow) = v["allowed"].as_str() else {
            return (false, false);
        };
        let Some(deny) = v["blocked"].as_str() else {
            return (false, false);
        };
        let positive = [(allow.to_owned(), true), (deny.to_owned(), true)];
        let bounded = |mode: Value| {
            let mut d = probe(&self.c, "kubernetes");
            d.spec["network"] = mode;
            d
        };
        if self
            .probe_workspace(bounded(json!({"mode":"inherit"})), &positive)
            .await
            .is_err()
        {
            return (false, false);
        }
        let deny_ok = self
            .probe_workspace(
                bounded(json!({"mode":"deny"})),
                &[(allow.into(), false), (deny.into(), false)],
            )
            .await
            .is_ok();
        let allowed = allow.rsplit_once(':').map(|(host, _)| host).unwrap_or("");
        let allow_ok = self.c.options["cilium_dns"] == true
            && self
                .probe_workspace(
                    bounded(json!({"mode":"allowlist","hosts":[allowed]})),
                    &[(allow.into(), true), (deny.into(), false)],
                )
                .await
                .is_ok();
        (deny_ok, allow_ok)
    }
}
pub fn cilium_policy(d: &Dispatch) -> Result<Value> {
    let hosts = d.spec["network"]["hosts"]
        .as_array()
        .context("allowlist names")?;
    let matches: Vec<_> = hosts.iter().map(|host| json!({"matchName":host})).collect();
    Ok(
        json!({"apiVersion":"cilium.io/v2","kind":"CiliumNetworkPolicy","metadata":{"name":format!("asb-{}",d.sandbox),"labels":{"agentsandbox-id":d.sandbox}},
   "spec":{"endpointSelector":{"matchLabels":{"agentsandbox-id":d.sandbox}},"egress":[
     {"toEndpoints":[{"matchLabels":{"k8s:io.kubernetes.pod.namespace":"kube-system","k8s:k8s-app":"kube-dns"}}],"toPorts":[{"ports":[{"port":"53","protocol":"ANY"}],"rules":{"dns":matches}}]},
     {"toFQDNs":matches}]}}),
    )
}
