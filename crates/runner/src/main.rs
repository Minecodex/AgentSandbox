mod channel_process;
mod config;
mod docker;
#[cfg(test)]
mod driver_recovery_tests;
#[cfg(test)]
mod driver_tests;
mod hosts;
mod initialize;
mod instance_sample;
mod kubernetes;
mod native_stream;
mod placement;
#[cfg(test)]
mod qemu_tests;
mod report;
mod ssh_recovery;
mod stream_loop;
mod verification;
mod vms;
mod volume;
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::{Dispatch, Job, Submit};
use base64::{Engine, engine::general_purpose::STANDARD};
use config::{Config, read, save};
use reqwest::Client;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
#[derive(Clone)]
struct Runner {
    c: Config,
    client: Client,
    docker: Option<docker::Docker>,
}
impl Runner {
    async fn rpc(&self, d: &Dispatch, v: &Value) -> Result<Value> {
        match self.c.kind.as_str() {
            "docker" => {
                self.docker
                    .as_ref()
                    .unwrap()
                    .rpc(d.native.as_deref().context("native ID")?, v)
                    .await
            }
            "kubernetes" => kubernetes::Kubernetes::new(&self.c).rpc(d, v).await,
            "local" => hosts::local_rpc(&self.c, d, v).await,
            "ssh" if self.c.options["resident"] == true => {
                hosts::managed_ssh(&self.c, d, hosts::target(&self.c, d)?, v).await
            }
            "ssh" => hosts::pure(&self.c, d, v),
            "firecracker" => vms::fc_rpc(&self.c, d, v).await,
            "windows" => vms::windows_rpc(&self.c, d, v).await,
            _ => bail!("invalid driver"),
        }
    }
    async fn create(&self, d: &Dispatch) -> Result<Value> {
        let mut result = match self.c.kind.as_str() {
            "docker" => {
                let (id, node) = self.docker.as_ref().unwrap().create(&self.c, d).await?;
                json!({"state":"ready","native":id,"node":node})
            }
            "kubernetes" => {
                let (id, node) = kubernetes::Kubernetes::new(&self.c).create(d).await?;
                json!({"state":"ready","native":id,"node":node})
            }
            "local" => {
                hosts::local_rpc(&self.c, d, &json!({"action":"version"})).await?;
                json!({"state":"ready","native":d.sandbox,"node":self.c.id})
            }
            "ssh" => {
                let host = hosts::target(&self.c, d)?;
                if self.c.options["resident"] == true {
                    hosts::managed_ssh(&self.c, d, host, &json!({"action":"version"})).await?;
                } else {
                    config::command("ssh", &hosts::ssh_args(host, "exit 0")?, None).await?;
                }
                json!({"state":"ready","native":d.sandbox,"node":self.c.id})
            }
            "firecracker" => vms::firecracker(&self.c, d, "create").await?,
            "windows" => vms::windows(&self.c, d, "create").await?,
            _ => bail!("unknown driver"),
        };
        if self.c.kind == "local" || (self.c.kind == "ssh" && self.c.options["resident"] == true) {
            self.rpc(d, &json!({"action":"bind_attachment","sandbox":d.sandbox}))
                .await?;
        }
        let mut target = d.clone();
        target.native = result["native"].as_str().map(str::to_owned);
        let seeded = self.c.dir(&d.sandbox)?.join("seeded");
        if let Some(sid) = d.payload["source"]["source_id"]
            .as_str()
            .filter(|_| !seeded.exists())
        {
            let url = self.url(&format!("/sources/{}/{}", d.project, sid));
            let bytes = self
                .client
                .get(url)
                .send()
                .await?
                .error_for_status()?
                .bytes()
                .await?;
            ensure!(
                asb_protocol::digest(&bytes) == d.payload["source"]["tree_sha256"],
                "source integrity mismatch"
            );
            let files: Value = serde_json::from_slice(&bytes)?;
            self.rpc(&target, &json!({"action":"seed","files":files}))
                .await?;
            save(&seeded, &json!({"native":target.native,"source":sid}))?;
        }
        let init = self.initialize(&target).await?;
        result["initialization"] = init.clone();
        if init["state"] != "ready" {
            result["state"] = json!(if init["state"] == "failed" {
                "init_failed"
            } else {
                "allocated"
            });
            save(
                &self.c.dir(&d.sandbox)?.join("allocated"),
                &json!({"id":target.native,"project":d.project,"manager":d.manager,"revision":d.revision}),
            )?;
        }
        result["node"] = result.get("node").cloned().unwrap_or(json!(self.c.id));
        Ok(result)
    }
    fn url(&self, tail: &str) -> String {
        format!(
            "{}/internal/managers/{}{}",
            self.c.control_url.trim_end_matches('/'),
            self.c.id,
            tail
        )
    }
    async fn deliver(&self, revision: i64) {
        loop {
            let action = async {
                let v: Value = self
                    .client
                    .post(self.url("/poll"))
                    .json(&json!({"lane":"delivery","manager_revision":revision}))
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?;
                if v["task"].is_null() {
                    return Ok::<_, anyhow::Error>(false);
                }
                let d: Dispatch = serde_json::from_value(v["task"].clone())?;
                let r = self.advance(&d).await.unwrap_or_else(|e| {
                    eprintln!("delivery {}: {e}", d.task_id);
                    json!({"state":"retry"})
                });
                self.client
                    .post(self.url(&format!("/tasks/{}", d.task_id.replace('/', "%2F"))))
                    .json(&json!({"generation":d.generation,"result":r}))
                    .send()
                    .await?
                    .error_for_status()?;
                Ok(true)
            }
            .await;
            tokio::time::sleep(Duration::from_millis(if matches!(action, Ok(true)) {
                20
            } else {
                450
            }))
            .await;
        }
    }
    async fn spool(&self, d: &Dispatch, r: &mut Value) -> Result<()> {
        let file_dir = self
            .c
            .dir(&d.sandbox)?
            .join("spool")
            .join(d.attempt.as_deref().context("attempt")?);
        fs::create_dir_all(&file_dir)?;
        for o in r["outputs"].as_array().into_iter().flatten() {
            if o["status"] != "staged" {
                continue;
            }
            let index = o["index"].as_u64().context("output index")?;
            let path = file_dir.join(index.to_string());
            if path.exists() {
                continue;
            }
            let tmp = path.with_extension("writing");
            let mut f = fs::File::create(&tmp)?;
            let mut offset = 0;
            let size = o["size_bytes"].as_u64().context("size")?;
            let mut h = <sha2::Sha256 as sha2::Digest>::new();
            use sha2::Digest;
            while offset < size {
                let chunk = self
                    .rpc(
                        d,
                        &json!({"action":"chunk","id":d.attempt,"index":index,"offset":offset}),
                    )
                    .await?;
                let data = STANDARD.decode(chunk["data"].as_str().context("bytes")?)?;
                ensure!(
                    !data.is_empty() && offset + data.len() as u64 <= size,
                    "invalid frozen chunk"
                );
                f.write_all(&data)?;
                h.update(&data);
                offset += data.len() as u64;
            }
            ensure!(
                hex::encode(h.finalize()) == o["sha256"],
                "staged output hash mismatch"
            );
            f.sync_all()?;
            fs::rename(tmp, path)?;
        }
        save(&file_dir.join("manifest"), &r["outputs"])?;
        Ok(())
    }
    async fn advance(&self, d: &Dispatch) -> Result<Value> {
        let dir = self.c.dir(&d.sandbox)?;
        fs::create_dir_all(&dir)?;
        let binding = dir.join("binding");
        if d.kind == "create" {
            if binding.exists() {
                let prior = read(&binding)?;
                ensure!(
                    prior["manager"] == d.manager
                        && prior["project"] == d.project
                        && prior["revision"] == d.revision,
                    "binding mismatch"
                );
                return Ok(prior["receipt"].clone());
            }
            let r = self.create_receipt(d).await?;
            if r["state"] == "ready" {
                save(
                    &binding,
                    &json!({"manager":d.manager,"project":d.project,"revision":d.revision,"receipt":r}),
                )?;
            }
            return Ok(r);
        }
        let original = if !binding.exists() && d.kind == "release" {
            let mut v = read(&dir.join("allocated"))?;
            v["receipt"] = json!({"native":v["id"]});
            v
        } else {
            read(&binding)?
        };
        ensure!(
            original["project"] == d.project
                && original["manager"] == d.manager
                && original["revision"] == d.revision
                && original["receipt"]["native"] == json!(d.native),
            "original binding mismatch"
        );
        let native = d.native.as_deref().context("native object")?;
        if d.kind == "metrics" {
            return self.sample_instance(d).await;
        }
        if d.kind == "snapshot" {
            let manifest = match self
                .rpc(
                    d,
                    &json!({"action":"snapshot","exclude":d.payload["exclude"]}),
                )
                .await
            {
                Ok(v) => v,
                Err(e)
                    if [
                        "workspace snapshot entry limit",
                        "workspace snapshot byte limit",
                        "workspace snapshot scan limit",
                        "unsupported workspace snapshot entry",
                    ]
                    .iter()
                    .any(|s| e.to_string().contains(s)) =>
                {
                    return Ok(
                        json!({"state":"rejected","code":"SnapshotContentUnsupported","message":e.to_string(),"native":native}),
                    );
                }
                Err(e) => return Err(e),
            };
            self.client
                .post(self.url(&format!("/snapshots/{}", d.task_id)))
                .json(&json!({"generation":d.generation,"files":manifest["files"]}))
                .send()
                .await?
                .error_for_status()?;
            return Ok(json!({"state":"snapshot","native":native}));
        }
        if d.kind == "purge" {
            let attempt = d.payload["attempt"].as_str().context("attempt")?;
            ensure!(asb_protocol::safe_id(attempt), "invalid attempt");
            if d.payload["guest_live"] == true
                && d.payload["env_state"] != "terminated"
                && (self.c.kind != "ssh" || self.c.options["resident"] == true)
            {
                let _ = self.rpc(d, &json!({"action":"purge","id":attempt})).await?;
            }
            for path in [
                dir.join("spool").join(attempt),
                dir.join("ssh").join(attempt),
            ] {
                if path.is_dir() {
                    fs::remove_dir_all(path)?;
                }
            }
            for path in [
                dir.join(format!("terminal-{attempt}")),
                dir.join(format!("issued-{attempt}")),
                dir.join(attempt),
            ] {
                if path.is_file() {
                    fs::remove_file(path)?;
                }
            }
            return Ok(json!({"state":"purged","native":native}));
        }
        if d.kind == "release" || matches!(d.kind.as_str(), "pause" | "resume" | "snapshot") {
            match self.c.kind.as_str() {
                "docker" => {
                    return if d.kind == "release" {
                        self.docker.as_ref().unwrap().release(d).await
                    } else {
                        self.docker.as_ref().unwrap().lifecycle(d).await
                    };
                }
                "kubernetes" if d.kind == "release" => {
                    return kubernetes::Kubernetes::new(&self.c).release(d).await;
                }
                "windows" => return vms::windows(&self.c, d, &d.kind).await,
                "firecracker" => return vms::firecracker(&self.c, d, &d.kind).await,
                "ssh" | "local" if d.kind == "release" => {
                    if self.c.kind == "local" || self.c.options["resident"] == true {
                        let v = self
                            .rpc(d, &json!({"action":"detach","sandbox":d.sandbox}))
                            .await?;
                        if v["state"] != "detached" {
                            return Ok(json!({"state":"retry"}));
                        }
                    }
                    return Ok(json!({"state":"detached","native":native}));
                }
                _ => bail!("unsupported lifecycle"),
            }
        }
        if d.kind.starts_with("shell_") {
            if d.kind == "shell_open"
                && self.rpc(d, &json!({"action":"version"})).await?["shell"] != true
            {
                return Ok(json!({"state":"rejected","native":native}));
            }
            let mut v=self.rpc(d,&json!({"action":if d.kind=="shell_open"{"shell.open"}else{"shell.close"},"id":d.payload["id"],"cwd":d.payload["cwd"],"envs":d.spec["envs"]})).await?;
            v["native"] = json!(native);
            return Ok(v);
        }
        let attempt = d.attempt.as_deref().context("attempt")?;
        if d.kind == "upload" {
            let spool = dir.join("spool").join(attempt);
            let manifest = read(&spool.join("manifest"))?;
            for f in d.payload["files"].as_array().context("outputs")? {
                if f["status"] != "staged" {
                    continue;
                }
                let o = manifest
                    .as_array()
                    .and_then(|v| v.iter().find(|o| o["path"] == f["path"]))
                    .context("missing frozen file")?;
                let index = o["index"].as_u64().context("output index")?;
                let bytes = fs::read(spool.join(index.to_string()))?;
                ensure!(
                    asb_protocol::digest(&bytes) == f["sha256"],
                    "frozen bytes changed"
                );
                self.client
                    .put(self.url(&format!(
                        "/outputs/{}/{}",
                        d.operation.as_deref().unwrap(),
                        f["id"].as_str().context("file ID")?
                    )))
                    .body(bytes)
                    .send()
                    .await?
                    .error_for_status()?;
            }
            return Ok(json!({"state":"uploaded","native":native}));
        }
        ensure!(
            matches!(d.kind.as_str(), "run" | "stop"),
            "unsupported work item"
        );
        let req: Submit = serde_json::from_value(d.payload["request"].clone())?;
        let issued = dir.join(format!("issued-{attempt}"));
        let terminal = dir.join(format!("terminal-{attempt}"));
        if terminal.exists() {
            return read(&terminal);
        }
        let stop = d.kind == "stop" || d.payload["cancel"] == "requested";
        let mut call = req.call.clone();
        if matches!(call.kind.as_str(), "exec" | "terminal.open") {
            let mut base: std::collections::BTreeMap<String, String> =
                serde_json::from_value(d.spec["envs"].clone()).unwrap_or_default();
            base.extend(call.envs);
            call.envs = base;
        }
        let job = Job {
            id: attempt.into(),
            call,
            outputs: req.outputs,
            timeout_ms: req.run_timeout_ms,
            capture_diff: true,
            output_limit: 256 << 20,
        };
        let mut r = if stop && !issued.exists() {
            json!({"state":"cancelled","exit_code":null,"remote_exit_confirmed":true,"finished_at":asb_protocol::now(),"outputs":[]})
        } else if stop {
            self.rpc(d, &json!({"action":"stop","id":attempt})).await?
        } else if issued.exists() {
            self.rpc(d, &json!({"action":"status","id":attempt}))
                .await
                .unwrap_or_else(|_| json!({"state":"unknown","id":d.payload["command_id"]}))
        } else {
            save(&issued, &json!({"id":attempt,"at":asb_protocol::now()}))?;
            self.rpc(d, &json!({"action":"start","job":job})).await?
        };
        if job.call.kind == "exec" && self.c.kind != "ssh" || job.call.background {
            let offset = d.payload["log_offset"].as_u64().unwrap_or(0);
            let mut collected = Vec::new();
            let terminal = !matches!(
                r["state"].as_str(),
                Some("running" | "starting" | "unknown")
            );
            loop {
                let next = offset + collected.len() as u64;
                if next >= 4 << 20 {
                    break;
                }
                let chunk = self
                    .rpc(
                        d,
                        &json!({"action":"logs","id":attempt,"stream":"stdout","offset":next}),
                    )
                    .await;
                let Ok(chunk) = chunk else { break };
                let bytes = STANDARD.decode(chunk["data"].as_str().unwrap_or(""))?;
                let len = bytes.len();
                collected.extend(bytes);
                if !terminal || len < 192 * 1024 {
                    break;
                }
            }
            if !collected.is_empty() {
                r["log_offset"] = json!(offset);
                r["log_chunk"] = json!(STANDARD.encode(collected));
            }
        }
        r["native"] = json!(native);
        if matches!(
            r["state"].as_str(),
            Some("succeeded" | "failed" | "cancelled" | "error")
        ) {
            self.spool(d, &mut r).await?;
            save(&terminal, &r)?;
        }
        Ok(r)
    }
    async fn verified(
        &self,
    ) -> Result<(Vec<String>, std::collections::BTreeMap<String, Vec<String>>)> {
        let c = &self.c;
        match c.kind.as_str() {
            "docker" => {
                self.docker.as_ref().unwrap().info().await?;
            }
            "kubernetes" => {
                kubernetes::Kubernetes::new(c)
                    .call(&["auth", "can-i", "create", "pods", "--quiet"], None)
                    .await?;
            }
            "local" => {
                ensure!(
                    cfg!(target_os = "linux") && c.guest_binary.is_file(),
                    "Linux guest executable required"
                );
                ensure!(
                    Path::new(c.opt("workspace_root")?).is_dir(),
                    "authorized workspace root missing"
                );
            }
            "ssh" => ensure!(
                c.options["hosts"].is_object(),
                "authorized SSH host map required"
            ),
            "firecracker" => ensure!(
                Path::new("/dev/kvm").exists()
                    && Path::new(c.opt("jailer")?).is_file()
                    && c.options["templates"].is_object(),
                "KVM, jailer and imported templates required"
            ),
            "windows" if c.options["provider"] == "qemu" => {
                config::command(
                    "virsh",
                    &config::args(&[
                        "--connect",
                        c.options["uri"].as_str().unwrap_or("qemu:///system"),
                        "version",
                    ]),
                    None,
                )
                .await?;
            }
            "windows" if c.options["provider"] == "hyperv" => {
                config::command(
                    "powershell.exe",
                    &config::args(&[
                        "-NoProfile",
                        "-Command",
                        "Get-VMHost -ErrorAction Stop | Out-Null",
                    ]),
                    None,
                )
                .await?;
            }
            _ => bail!("unsupported manager"),
        };
        let mut runtimes = vec![c.kind.clone()];
        let mut nodes = std::collections::BTreeMap::new();
        if c.kind == "kubernetes" {
            for node in report::kube_ready_nodes(c).await.unwrap_or_default() {
                let mut supported = vec!["kubernetes".to_owned()];
                for runtime in ["gvisor", "kata"] {
                    if c.options["handlers"][runtime].is_string()
                        && self.check_handler(runtime, Some(&node)).await
                    {
                        supported.push(runtime.into());
                        if !runtimes.iter().any(|r| r == runtime) {
                            runtimes.push(runtime.into());
                        }
                    }
                }
                nodes.insert(node, supported);
            }
        } else if c.kind == "docker" {
            for runtime in ["gvisor", "kata"] {
                if c.options["handlers"][runtime].is_string()
                    && self.check_handler(runtime, None).await
                {
                    runtimes.push(runtime.into());
                }
            }
        }
        Ok((runtimes, nodes))
    }
}
fn probe(c: &Config, runtime: &str) -> Dispatch {
    Dispatch {
        task_id: "probe".into(),
        generation: 1,
        kind: "create".into(),
        project: "manager-probe".into(),
        sandbox: asb_protocol::new_id(),
        manager: c.id.clone(),
        revision: 0,
        native: None,
        operation: None,
        attempt: None,
        payload: Value::Null,
        spec: json!({"runtime":runtime,"artifact":{"ref":c.options["probe_image"].as_str().unwrap_or("debian:bookworm-slim")},"resources":{"cpu":0.25,"memory_gib":0.125,"disk_gib":0.25},"network":{"mode":"inherit"}}),
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let arg = args
        .next()
        .context("usage: agentsandbox-runner <config.json>")?;
    if arg == "ssh-job" {
        return hosts::ssh_job(&PathBuf::from(args.next().context("job directory")?));
    }
    let base = Config::read(Path::new(&arg))?;
    let c = base.clone();
    let mut runner = Runner {
        client: c.client()?,
        docker: if c.kind == "docker" {
            Some(docker::Docker::new(&c)?)
        } else {
            None
        },
        c,
    };
    let mut verified = Vec::new();
    let mut verified_nodes = std::collections::BTreeMap::new();
    let mut verified_at = None;
    let mut reports = report::Reports::new();
    let mut revision = 0;
    let mut network = (false, false);
    let mut delivery: Option<tokio::task::JoinHandle<()>> = None;
    let mut channels: Option<tokio::task::JoinHandle<()>> = None;
    let mut storage: Option<tokio::task::JoinHandle<()>> = None;
    loop {
        if verified_at.is_none_or(|t: std::time::Instant| t.elapsed() > Duration::from_secs(300)) {
            match runner.verified().await {
                Ok((v, nodes)) => {
                    verified = v;
                    verified_nodes = nodes;
                    network = runner.network_proof().await;
                }
                Err(e) => {
                    eprintln!("manager verification: {e}");
                    verified.clear();
                    verified_nodes.clear();
                }
            }
            verified_at = Some(std::time::Instant::now());
        }
        let mut report = reports
            .get(
                &runner.c,
                runner.docker.as_ref(),
                &verified,
                &verified_nodes,
                revision,
            )
            .await;
        report["capabilities"]["network_deny"] = json!(network.0);
        report["capabilities"]["network_allowlist"] = json!(network.1);
        let run = async {
            let response: Value = runner
                .client
                .post(runner.url("/poll"))
                .json(&report)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            if let Some(next) = response.get("configuration") {
                let mut config = base.clone();
                ensure!(
                    next["kind"] == config.kind,
                    "manager and installed driver differ"
                );
                for k in [
                    "endpoint",
                    "namespace",
                    "context",
                    "handlers",
                    "network",
                    "switch",
                    "provider",
                    "probe_image",
                    "guest_image",
                    "storage_class",
                    "node_stats_proxy",
                    "node_stats_concurrency",
                ] {
                    if let Some(value) = next["settings"].get(k) {
                        config.options[k] = value.clone();
                    }
                }
                runner.docker = if config.kind == "docker" {
                    Some(docker::Docker::new(&config)?)
                } else {
                    None
                };
                runner.c = config;
                revision = next["revision"]
                    .as_i64()
                    .context("configuration revision")?;
                if let Some(old) = delivery.take() {
                    old.abort();
                }
                let sender = runner.clone();
                delivery = Some(tokio::spawn(async move { sender.deliver(revision).await }));
                if let Some(old) = channels.take() {
                    old.abort();
                }
                let connector = runner.clone();
                channels = Some(tokio::spawn(
                    async move { connector.channels(revision).await },
                ));
                if let Some(old) = storage.take() {
                    old.abort();
                }
                let storage_runner = runner.clone();
                storage = Some(tokio::spawn(async move {
                    storage_runner.volumes(revision).await
                }));
                verified_at = None;
                reports = report::Reports::new();
                return Ok(false);
            }
            if response["task"].is_null() {
                return Ok::<_, anyhow::Error>(false);
            }
            let d: Dispatch = serde_json::from_value(response["task"].clone())?;
            let result =
                match tokio::time::timeout(Duration::from_secs(75), runner.advance(&d)).await {
                    Ok(Ok(v)) => v,
                    Ok(Err(e)) => {
                        eprintln!("{} {}: {}", d.kind, d.task_id, e);
                        json!({"state":"retry","message":e.to_string()})
                    }
                    Err(_) => json!({"state":"retry"}),
                };
            if d.kind == "release"
                && matches!(result["state"].as_str(), Some("deleted" | "detached"))
            {
                runner.clear_initialization_cache(&d)?;
            }
            let task = d.task_id.replace('/', "%2F");
            runner
                .client
                .post(runner.url(&format!("/tasks/{task}")))
                .json(&json!({"generation":d.generation,"result":result}))
                .send()
                .await?
                .error_for_status()?;
            Ok(true)
        }
        .await;
        let wait = match run {
            Ok(true) => 15,
            Ok(false) => 250,
            Err(e) => {
                eprintln!("runner connection: {e}");
                1500
            }
        };
        tokio::time::sleep(Duration::from_millis(wait)).await;
    }
}
