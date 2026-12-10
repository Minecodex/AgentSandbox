use crate::{
    config::{Config, args, command},
    docker::Docker,
    kubernetes::Kubernetes,
};
use futures_util::{StreamExt, stream};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
pub struct Reports {
    at: Option<Instant>,
    nodes: Value,
}
impl Reports {
    pub fn new() -> Self {
        Self {
            at: None,
            nodes: Value::Null,
        }
    }
    pub async fn get(
        &mut self,
        c: &Config,
        driver: Option<&Docker>,
        verified: &[String],
        verified_nodes: &BTreeMap<String, Vec<String>>,
        revision: i64,
    ) -> Value {
        if self.at.is_none_or(|t| t.elapsed() > Duration::from_secs(5)) {
            self.nodes = match c.kind.as_str() {
                "docker" => match driver.unwrap().info().await {
                    Ok(i) => {
                        json!([
                          {"id":i["ID"].as_str().unwrap_or(&c.id),"name":i["Name"],"scope":"docker_engine","capacity":{"cpu":i["NCPU"],"memory_bytes":i["MemTotal"]},"metrics":{"cpu_percent":null,"memory_total_bytes":i["MemTotal"],"disk":null},"sampled_at":asb_protocol::now()},
                          {"id":format!("runner-{}",c.id),"name":c.id,"scope":"runner_host","schedulable":false,"metrics":crate::config::metrics(),"sampled_at":asb_protocol::now()}
                        ])
                    }
                    Err(_) => json!([]),
                },
                "kubernetes" => kube_nodes(c).await.unwrap_or(json!([])),
                "local" | "firecracker" => {
                    json!([{"id":c.id,"scope":"runner_host","metrics":crate::config::metrics(),"sampled_at":asb_protocol::now()}])
                }
                "windows" if c.options["provider"] == "hyperv" => {
                    let metrics=command("powershell.exe",&args(&["-NoProfile","-NonInteractive","-Command","$os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; @{cpu_percent=$cpu;memory_total_bytes=[long]$os.TotalVisibleMemorySize*1024;memory_used_bytes=([long]$os.TotalVisibleMemorySize-$os.FreePhysicalMemory)*1024} | ConvertTo-Json -Compress"]),None).await.ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).unwrap_or(json!({}));
                    json!([{"id":c.id,"scope":"hypervisor_host","metrics":metrics,"sampled_at":asb_protocol::now()}])
                }
                "windows" => {
                    json!([{"id":c.id,"scope":"hypervisor_host","metrics":crate::config::metrics(),"sampled_at":asb_protocol::now()}])
                }
                _ => {
                    json!([{"id":c.id,"scope":"ssh_connector","metrics":{"cpu_percent":null,"memory_used_bytes":null,"disk":null},"sampled_at":asb_protocol::now()}])
                }
            };
            self.at = Some(Instant::now());
        }
        let mut report = c.report(verified, json!({}));
        report["nodes"] = self.nodes.clone();
        for n in report["nodes"].as_array_mut().into_iter().flatten() {
            let node = n["id"].as_str().unwrap_or("");
            n["verified_runtimes"] = if c.kind == "kubernetes" {
                json!(verified_nodes.get(node).cloned().unwrap_or_default())
            } else {
                json!(verified)
            };
        }
        report["manager_revision"] = json!(revision);
        report["kind"] = json!(c.kind);
        report
    }
}
async fn kube_nodes(c: &Config) -> anyhow::Result<Value> {
    let api = Kubernetes::new(c);
    let nodes: Value =
        serde_json::from_slice(&api.call(&["get", "nodes", "-o", "json"], None).await?)?;
    let metrics: Value = api
        .call(
            &["get", "--raw", "/apis/metrics.k8s.io/v1beta1/nodes"],
            None,
        )
        .await
        .ok()
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or(Value::Null);
    let used: BTreeMap<&str, &Value> = metrics["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| Some((v["metadata"]["name"].as_str()?, v)))
        .collect();
    let mut summaries = BTreeMap::new();
    if c.options["node_stats_proxy"] == true {
        let api = &api;
        let requests = nodes["items"]
            .as_array()
            .into_iter()
            .flatten()
            .take(512)
            .filter_map(|n| n["metadata"]["name"].as_str())
            .map(|name| async move {
                let path = format!("/api/v1/nodes/{name}/proxy/stats/summary");
                let value = tokio::time::timeout(
                    Duration::from_millis(1500),
                    api.call(&["get", "--raw", &path], None),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
                (name.to_owned(), value)
            });
        let concurrency = c.options["node_stats_concurrency"]
            .as_u64()
            .unwrap_or(2)
            .clamp(1, 4) as usize;
        let mut pending = stream::iter(requests).buffer_unordered(concurrency);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        while let Ok(Some((name, value))) = tokio::time::timeout_at(deadline, pending.next()).await
        {
            if let Some(value) = value {
                summaries.insert(name, value);
            }
        }
    }
    let mut items = vec![];
    for n in nodes["items"].as_array().into_iter().flatten() {
        let Some(id) = n["metadata"]["name"].as_str() else {
            continue;
        };
        let m = used.get(id);
        let summary = summaries.get(id).unwrap_or(&Value::Null);
        let alloc = &n["status"]["allocatable"];
        let quantity = |s: Option<&str>| -> Option<f64> {
            let s = s?;
            for (k, mult) in [
                ("Ki", 1024.),
                ("Mi", 1048576.),
                ("Gi", 1073741824.),
                ("n", 1e-9),
                ("u", 1e-6),
                ("m", 1e-3),
            ] {
                if let Some(v) = s.strip_suffix(k) {
                    return v.parse::<f64>().ok().map(|n| n * mult);
                }
            }
            s.parse().ok()
        };
        let cpu = quantity(n["status"]["capacity"]["cpu"].as_str())
            .or_else(|| quantity(alloc["cpu"].as_str()));
        let usage = m
            .and_then(|v| quantity(v["usage"]["cpu"].as_str()))
            .or_else(|| {
                summary["node"]["cpu"]["usageNanoCores"]
                    .as_f64()
                    .map(|n| n / 1e9)
            });
        let memory = m
            .and_then(|v| quantity(v["usage"]["memory"].as_str()))
            .or_else(|| summary["node"]["memory"]["workingSetBytes"].as_f64());
        let disk = summary["node"]["fs"]["capacityBytes"]
            .as_u64()
            .zip(summary["node"]["fs"]["usedBytes"].as_u64())
            .filter(|(total, _)| *total > 0)
            .map(|(total, used)| json!({"total_bytes":total,"used_bytes":used}));
        let at = m
            .and_then(|v| v["timestamp"].as_str())
            .or_else(|| summary["node"]["cpu"]["time"].as_str())
            .or_else(|| summary["node"]["fs"]["time"].as_str());
        items.push(json!({"id":id,"scope":"kubernetes_node","capacity":alloc,"schedulable":node_ready(n),"metrics":{"cpu_percent":cpu.zip(usage).filter(|(c,_)|*c>0.).map(|(c,u)|100.*u/c),"memory_total_bytes":quantity(n["status"]["capacity"]["memory"].as_str()),"memory_used_bytes":memory,"disk":disk,"sources":{"cpu_memory":if m.is_some(){"resource_metrics"}else if !summary.is_null(){"kubelet_summary"}else{"unavailable"},"disk":if summary["node"]["fs"].is_object(){"kubelet_node_fs"}else if c.options["node_stats_proxy"]==true{"permission_or_source_unavailable"}else{"node_stats_proxy_disabled"}}},"sampled_at":at}));
    }
    Ok(json!(items))
}

fn node_ready(node: &Value) -> bool {
    node["spec"]["unschedulable"] != true
        && node["status"]["conditions"]
            .as_array()
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|v| v["type"] == "Ready" && v["status"] == "True")
            })
}
pub async fn kube_ready_nodes(c: &Config) -> anyhow::Result<Vec<String>> {
    let nodes: Value = serde_json::from_slice(
        &Kubernetes::new(c)
            .call(&["get", "nodes", "-o", "json"], None)
            .await?,
    )?;
    Ok(nodes["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| node_ready(n))
        .filter_map(|n| n["metadata"]["name"].as_str().map(str::to_owned))
        .collect())
}
