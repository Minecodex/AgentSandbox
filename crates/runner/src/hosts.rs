use crate::config::{Config, args, command, read, save};
use anyhow::{Context, Result, ensure};
use asb_protocol::{Dispatch, safe_id};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}
pub fn local_work(c: &Config, d: &Dispatch) -> Result<PathBuf> {
    let root = Path::new(c.opt("workspace_root")?).canonicalize()?;
    let rel = d.spec["workspace_source"]["directory"].as_str();
    if let Some(raw) = rel {
        let path = Path::new(raw).canonicalize()?;
        ensure!(
            path.starts_with(&root),
            "directory outside authorized workstation"
        );
        return Ok(path);
    }
    let folder = root.join(&d.project).join(&d.sandbox);
    fs::create_dir_all(&folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o777))?;
    }
    Ok(folder)
}
pub async fn local_rpc(c: &Config, d: &Dispatch, v: &Value) -> Result<Value> {
    use tokio::io::AsyncWriteExt;
    let mut child = tokio::process::Command::new(&c.guest_binary)
        .arg("rpc")
        .env("ASB_STATE", c.dir(&d.sandbox)?.join("guest"))
        .env(
            "ASB_WORK_UID",
            c.options["work_uid"].as_u64().unwrap_or(65534).to_string(),
        )
        .env("ASB_WORKSPACE", local_work(c, d)?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut pipe = child.stdin.take().unwrap();
    pipe.write_all(&serde_json::to_vec(v)?).await?;
    drop(pipe);
    let out = child.wait_with_output().await?;
    ensure!(
        out.status.success(),
        "local guest rejected request: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(serde_json::from_slice(&out.stdout)?)
}
pub fn target<'a>(c: &'a Config, d: &Dispatch) -> Result<&'a Value> {
    let name = d.spec["host"].as_str().context("host")?;
    let host = c.options["hosts"]
        .get(name)
        .context("host is not authorized by this connector")?;
    ensure!(
        d.spec["credential_ref"] == host["credential_ref"]
            && d.spec["trust_ref"] == host["trust_ref"],
        "credential or host trust reference mismatch"
    );
    if let Some(dir) = d.spec["workspace_source"]["directory"].as_str() {
        ensure!(host["workspace"] == dir, "unauthorized remote directory");
    }
    Ok(host)
}
pub fn ssh_args(host: &Value, remote: &str) -> Result<Vec<String>> {
    let get = |k: &str| {
        host[k]
            .as_str()
            .with_context(|| format!("missing host parameter {k}"))
    };
    let hostname = get("hostname")?;
    let user = get("user")?;
    ensure!(
        !hostname.starts_with('-')
            && !user.starts_with('-')
            && user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid host identity"
    );
    let mut a = args(&[
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "ServerAliveInterval=5",
        "-o",
        "ServerAliveCountMax=2",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ForwardAgent=no",
        "-i",
        get("key_file")?,
        "-o",
        &format!("UserKnownHostsFile={}", get("known_hosts")?),
        "-p",
        &host["port"].as_u64().unwrap_or(22).to_string(),
    ]);
    a.extend([format!("{user}@{hostname}"), remote.into()]);
    Ok(a)
}
pub async fn managed_ssh(c: &Config, d: &Dispatch, host: &Value, v: &Value) -> Result<Value> {
    let guest = host["guest_path"]
        .as_str()
        .unwrap_or("/usr/local/bin/agentsandbox-guest");
    let remote = if c.kind == "windows" || c.options["guest_os"] == "windows" {
        ensure!(
            guest
                .chars()
                .all(|x| x.is_ascii_alphanumeric() || ":/\\._-".contains(x)),
            "invalid Windows guest path"
        );
        if c.kind == "ssh" {
            ensure!(safe_id(&d.sandbox), "invalid attachment ID");
            format!("{guest} rpc-bound {}", d.sandbox)
        } else {
            format!("{guest} rpc")
        }
    } else {
        let work = host["workspace"].as_str().unwrap_or("/workspace");
        format!(
            "ASB_STATE={} ASB_WORKSPACE={} {} rpc",
            quote(&format!(
                "{}/{}",
                host["state_root"]
                    .as_str()
                    .unwrap_or("/var/lib/agentsandbox"),
                d.sandbox
            )),
            quote(work),
            quote(guest)
        )
    };
    let out = command(
        c.options["ssh"].as_str().unwrap_or("ssh"),
        &ssh_args(host, &remote)?,
        Some(serde_json::to_vec(v)?),
    )
    .await?;
    Ok(serde_json::from_slice(&out)?)
}
pub fn pure(c: &Config, d: &Dispatch, v: &Value) -> Result<Value> {
    let host = target(c, d)?;
    let action = v["action"].as_str().context("action")?;
    if action == "version" {
        return Ok(json!({"version":1}));
    }
    let id = if action == "start" {
        v["job"]["id"].as_str()
    } else {
        v["id"].as_str()
    }
    .context("attempt")?;
    ensure!(safe_id(id), "invalid attempt");
    let root = c.dir(&d.sandbox)?.join("ssh");
    fs::create_dir_all(&root)?;
    let dir = root.join(id);
    if action == "start" && !dir.exists() {
        fs::create_dir(&dir)?;
        let call = &v["job"]["call"];
        let cmd = if let Some(argv) = call["argv"].as_array() {
            argv.iter()
                .map(|a| quote(a.as_str().unwrap_or("")))
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            call["command"].as_str().context("command")?.to_string()
        };
        let work = host["workspace"].as_str().unwrap_or(".");
        let envs: std::collections::BTreeMap<String, String> =
            serde_json::from_value(call["envs"].clone()).unwrap_or_default();
        let prefix = envs
            .iter()
            .map(|(k, v)| format!("export {k}={}; ", quote(v)))
            .collect::<String>();
        let remote = format!("cd {} && {prefix}{}", quote(work), cmd);
        save(
            &dir.join("request"),
            &json!({"args":ssh_args(host,&remote)?,"started_at":asb_protocol::now()}),
        )?;
        let mut child = Command::new(std::env::current_exe()?);
        child
            .arg("ssh-job")
            .arg(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            child.process_group(0);
        }
        child.spawn()?;
    }
    if action == "stop" && !dir.exists() {
        return Ok(json!({"state":"cancelled","exit_code":null,"remote_exit_confirmed":false}));
    }
    ensure!(dir.exists(), "original channel not found");
    if dir.join("result").exists() {
        return read(&dir.join("result"));
    }
    #[cfg(target_os = "linux")]
    if action == "stop" && dir.join("channel-process").exists() {
        crate::channel_process::close_original(&read(&dir.join("channel-process"))?)?;
    }
    if dir.join("lost").exists() || !ssh_observer_live(&dir) {
        let ts = chrono::Utc::now().timestamp_millis();
        let prior = if dir.join("probe").exists() {
            Some(read(&dir.join("probe"))?)
        } else {
            None
        };
        let (probe, view) = crate::ssh_recovery::inspect(prior, id, ts, None);
        save(&dir.join("probe"), &probe)?;
        if probe["completed"] == 5 {
            return Ok(
                json!({"state":"failed","source":"policy","exit_code":1,"finished_at":null,"remote_exit_confirmed":false,"ssh_retries":5,"ssh_channel_id":id,"ssh_recovery":view,"outputs":[]}),
            );
        }
        return Ok(json!({"state":"unknown","ssh_recovery":view}));
    }
    Ok(json!({"state":"running","started_at":read(&dir.join("request"))?["started_at"]}))
}
fn ssh_observer_live(dir: &Path) -> bool {
    if !dir.join("pid").exists() {
        return dir
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|e| e.as_secs() < 5);
    }
    #[cfg(target_os = "linux")]
    {
        let pid = fs::read_to_string(dir.join("pid")).unwrap_or_default();
        return Path::new("/proc").join(pid.trim()).exists();
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}
pub fn ssh_job(dir: &Path) -> Result<()> {
    let req = read(&dir.join("request"))?;
    fs::write(dir.join("pid"), std::process::id().to_string())?;
    let a: Vec<String> = serde_json::from_value(req["args"].clone())?;
    let mut child = Command::new("ssh")
        .args(a)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    #[cfg(target_os = "linux")]
    if let Some(start) = crate::channel_process::identity(child.id()) {
        save(
            &dir.join("channel-process"),
            &json!({"pid":child.id(),"start":start}),
        )?;
    }
    fn capture(
        mut stream: impl std::io::Read + Send + 'static,
    ) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut out = vec![];
            let mut buf = [0; 8192];
            while let Ok(n) = stream.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let keep = n.min(65536usize.saturating_sub(out.len()));
                out.extend_from_slice(&buf[..keep]);
            }
            out
        })
    }
    let o = capture(child.stdout.take().unwrap());
    let e = capture(child.stderr.take().unwrap());
    let status = child.wait()?;
    let stdout = o.join().unwrap_or_default();
    let stderr = e.join().unwrap_or_default();
    if status.code() == Some(255) || status.code().is_none() {
        fs::File::create(dir.join("lost"))?.write_all(b"original channel lost")?;
        return Ok(());
    }
    save(
        &dir.join("result"),
        &json!({"state":if status.success(){"succeeded"}else{"failed"},"source":"ssh","exit_code":status.code(),"remote_exit_confirmed":true,"started_at":req["started_at"],"finished_at":null,"stdout":String::from_utf8_lossy(&stdout),"stderr":String::from_utf8_lossy(&stderr),"outputs":[]}),
    )
}
