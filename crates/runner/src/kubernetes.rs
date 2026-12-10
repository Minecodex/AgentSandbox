use crate::config::{Config, args, command};
use anyhow::{Context, Result, ensure};
use asb_protocol::Dispatch;
use serde_json::{Value, json};
pub struct Kubernetes<'a> {
    c: &'a Config,
}
impl<'a> Kubernetes<'a> {
    pub(crate) async fn verify_stream_target(&self, d: &Dispatch) -> Result<()> {
        let pod = self
            .pod(&format!("asb-{}", d.sandbox))
            .await?
            .context("original Pod unavailable")?;
        self.check(d, &pod)?;
        ensure!(pod["status"]["phase"] == "Running", "Pod not running");
        Ok(())
    }
    pub(crate) fn storage_class(&self) -> Option<&str> {
        self.c.options["storage_class"].as_str()
    }
    pub fn new(c: &'a Config) -> Self {
        Self { c }
    }
    pub async fn call(&self, parts: &[&str], stdin: Option<Vec<u8>>) -> Result<Vec<u8>> {
        let mut argv = vec![];
        if let Some(path) = self.c.options["kubeconfig"].as_str() {
            argv.extend(args(&["--kubeconfig", path]));
        }
        if let Some(ctx) = self.c.options["context"].as_str() {
            argv.extend(args(&["--context", ctx]));
        }
        argv.extend(args(&[
            "--namespace",
            self.c.opt("namespace")?,
            "--request-timeout=35s",
        ]));
        argv.extend(args(parts));
        command(
            self.c.options["kubectl"].as_str().unwrap_or("kubectl"),
            &argv,
            stdin,
        )
        .await
    }
    async fn pod(&self, name: &str) -> Result<Option<Value>> {
        let data = self
            .call(
                &["get", "pod", name, "--ignore-not-found", "-o", "json"],
                None,
            )
            .await?;
        if data.is_empty() {
            Ok(None)
        } else {
            Ok(Some(serde_json::from_slice(&data)?))
        }
    }
    fn check(&self, d: &Dispatch, p: &Value) -> Result<()> {
        ensure!(
            p["metadata"]["labels"]["agentsandbox-project"] == d.project
                && p["metadata"]["labels"]["agentsandbox-id"] == d.sandbox,
            "Pod ownership mismatch"
        );
        if let Some(id) = &d.native {
            ensure!(p["metadata"]["uid"] == *id, "Pod UID changed");
        }
        Ok(())
    }
    pub async fn probe_id(&self, d: &Dispatch) -> Result<Option<String>> {
        let Some(p) = self.pod(&format!("asb-{}", d.sandbox)).await? else {
            return Ok(None);
        };
        self.check(d, &p)?;
        Ok(p["metadata"]["uid"].as_str().map(str::to_owned))
    }
    pub async fn create(&self, d: &Dispatch) -> Result<(String, String)> {
        self.verify_volume(d).await?;
        let name = format!("asb-{}", d.sandbox);
        let existing = self.pod(&name).await?;
        let pod = if let Some(v) = existing {
            v
        } else {
            let image = d.spec["artifact"]["ref"].as_str().context("image")?;
            let size = &d.spec["resources"];
            let labels = json!({"agentsandbox-id":d.sandbox,"agentsandbox-project":d.project,"agentsandbox-manager":d.manager});
            let resources = json!({"cpu":size["cpu"].to_string(),"memory":format!("{}Mi",(size["memory_gib"].as_f64().unwrap_or(1.)*1024.).ceil()),"ephemeral-storage":format!("{}Mi",(size["disk_gib"].as_f64().unwrap_or(1.)*1024.).ceil())});
            let mut spec = json!({"automountServiceAccountToken":false,"restartPolicy":"Never","terminationGracePeriodSeconds":3,
          "volumes":[{"name":"tools","emptyDir":{}},{"name":"workspace","emptyDir":{}},{"name":"state","emptyDir":{}}],
          "initContainers":[{"name":"install","image":self.c.opt("guest_image")?,"command":["/usr/local/bin/agentsandbox-guest","install","/tools/guest"],"volumeMounts":[{"name":"tools","mountPath":"/tools"}]}],
          "containers":[{"name":"sandbox","image":image,"command":["/tools/guest","hold"],"env":[{"name":"ASB_BOX_ID","value":d.sandbox}],"resources":{"limits":resources,"requests":resources},
          "volumeMounts":[{"name":"tools","mountPath":"/tools","readOnly":true},{"name":"workspace","mountPath":"/workspace"},{"name":"state","mountPath":"/var/lib/agentsandbox"}],
          "securityContext":{"runAsUser":0,"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"],"add":["SETUID","SETGID","CHOWN","KILL","DAC_OVERRIDE"]}}}]});
            if let Some(name) = d.spec["volume_binding"]["native"].as_str() {
                spec["volumes"][1] = json!({"name":"workspace","persistentVolumeClaim":{"claimName":name,"readOnly":d.spec["volume_binding"]["read_only"]==true}});
                spec["containers"][0]["volumeMounts"][1]["readOnly"] =
                    json!(d.spec["volume_binding"]["read_only"] == true);
                if d.spec["volume_binding"]["read_only"] == true {
                    spec["containers"][0]["env"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!({"name":"ASB_WORKSPACE_READONLY","value":"true"}));
                }
            }
            spec["containers"][0]["env"].as_array_mut().unwrap().push(
                json!({"name":"ASB_POD_UID","valueFrom":{"fieldRef":{"fieldPath":"metadata.uid"}}}),
            );
            let permitted_nodes = if let Some(node) = d.spec["node_id"].as_str() {
                json!([node])
            } else {
                d.spec["verified_node_ids"].clone()
            };
            if permitted_nodes.is_array() {
                ensure!(
                    !permitted_nodes.as_array().unwrap().is_empty(),
                    "no verified runtime nodes"
                );
                spec["affinity"] = json!({"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[{"matchFields":[{"key":"metadata.name","operator":"In","values":permitted_nodes}]}]}}});
            }
            let runtime = d.spec["runtime"].as_str().unwrap_or("kubernetes");
            if runtime != "kubernetes" {
                spec["runtimeClassName"] = json!(
                    self.c.options["handlers"][runtime]
                        .as_str()
                        .context("unverified RuntimeClass")?
                );
            }
            if d.spec["network"]["mode"] == "deny" {
                let policy = json!({"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy","metadata":{"name":name,"labels":labels},"spec":{"podSelector":{"matchLabels":{"agentsandbox-id":d.sandbox}},"policyTypes":["Egress"],"egress":[]}});
                self.call(&["apply", "-f", "-"], Some(serde_json::to_vec(&policy)?))
                    .await?;
            }
            let v = json!({"apiVersion":"v1","kind":"Pod","metadata":{"name":name,"labels":labels},"spec":spec});
            if d.spec["network"]["mode"] == "allowlist" {
                let policy = crate::verification::cilium_policy(d)?;
                self.call(&["apply", "-f", "-"], Some(serde_json::to_vec(&policy)?))
                    .await?;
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
        self.check(d, &pod)?;
        ensure!(pod["status"]["phase"] == "Running", "Pod guest not ready");
        let id = pod["metadata"]["uid"].as_str().context("Pod UID")?;
        self.rpc(d, &json!({"action":"version"})).await?;
        Ok((
            id.into(),
            pod["spec"]["nodeName"].as_str().context("node")?.into(),
        ))
    }
    pub async fn rpc(&self, d: &Dispatch, v: &Value) -> Result<Value> {
        let name = format!("asb-{}", d.sandbox);
        self.check(d, &self.pod(&name).await?.context("original Pod missing")?)?;
        let mut v = v.clone();
        v["_native"] = json!(d.native);
        Ok(serde_json::from_slice(
            &self
                .call(
                    &[
                        "exec",
                        "-i",
                        &name,
                        "-c",
                        "sandbox",
                        "--",
                        "/tools/guest",
                        "rpc",
                    ],
                    Some(serde_json::to_vec(&v)?),
                )
                .await?,
        )?)
    }
    pub async fn release(&self, d: &Dispatch) -> Result<Value> {
        let name = format!("asb-{}", d.sandbox);
        if let Some(p) = self.pod(&name).await? {
            self.check(d, &p)?;
            let url = format!(
                "/api/v1/namespaces/{}/pods/{name}",
                self.c.opt("namespace")?
            );
            self.call(&["delete","--raw",&url,"-f","-"],Some(serde_json::to_vec(&json!({"apiVersion":"v1","kind":"DeleteOptions","preconditions":{"uid":d.native},"gracePeriodSeconds":0}))?)).await?;
        }
        ensure!(self.pod(&name).await?.is_none(), "waiting for Pod deletion");
        if d.spec["network"]["mode"] == "deny" {
            self.call(
                &["delete", "networkpolicy", &name, "--ignore-not-found"],
                None,
            )
            .await?;
        }
        if d.spec["network"]["mode"] == "allowlist" {
            self.call(
                &["delete", "ciliumnetworkpolicy", &name, "--ignore-not-found"],
                None,
            )
            .await?;
        }
        Ok(json!({"state":"deleted","native":d.native}))
    }
}
