mod attachment;
mod bridge;
mod export;
mod filesystem;
mod fs;
mod process;
mod services;
mod shell;
mod sockets;
mod terminal;
mod usage;
mod vsock;
#[cfg(windows)]
mod winjob;
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::{Job, digest, now, safe_id};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    env, fs as stdfs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

fn state() -> PathBuf {
    env::var_os("ASB_STATE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(if cfg!(windows) {
                r"C:\ProgramData\AgentSandbox"
            } else {
                "/var/lib/agentsandbox"
            })
        })
}
fn workspace() -> PathBuf {
    env::var_os("ASB_WORKSPACE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(if cfg!(windows) {
                r"C:\workspace"
            } else {
                "/workspace"
            })
        })
}
fn private_dir(p: &Path) -> Result<()> {
    stdfs::create_dir_all(p)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        stdfs::set_permissions(p, stdfs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
fn jobdir(id: &str) -> Result<PathBuf> {
    ensure!(safe_id(id), "invalid identity");
    Ok(state().join("jobs").join(id))
}
fn input() -> Result<Value> {
    let mut b = Vec::new();
    std::io::stdin()
        .take(24 * 1024 * 1024 + 1)
        .read_to_end(&mut b)?;
    ensure!(b.len() <= 24 * 1024 * 1024, "request too large");
    Ok(serde_json::from_slice(&b)?)
}
fn launch(role: &str, id: &str) -> Result<()> {
    let mut child = Command::new(env::current_exe()?);
    child
        .args([role, id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        child.process_group(0);
    }
    child.spawn()?;
    Ok(())
}
fn status(dir: &Path) -> Result<Value> {
    if dir.join("status").exists() {
        fs::json_file(&dir.join("status"))
    } else {
        Ok(json!({"state":"unknown"}))
    }
}
fn start(v: Value) -> Result<Value> {
    let job: Job = serde_json::from_value(v)?;
    job.call.validate()?;
    let dir = jobdir(&job.id)?;
    private_dir(&state().join("jobs"))?;
    if let Err(e) = stdfs::create_dir(&dir) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.into());
        }
        let orig: Job = serde_json::from_value(fs::json_file(&dir.join("request"))?)?;
        ensure!(
            serde_json::to_value(orig)? == serde_json::to_value(&job)?,
            "attempt identity conflict"
        );
        return status(&dir);
    }
    fs::atomic(&dir.join("request"), &serde_json::to_vec(&job)?)?;
    fs::save(
        &dir.join("status"),
        &json!({"state":"starting","id":job.id}),
    )?;
    if job.call.kind == "shell.run" {
        shell::enqueue(&job, &dir)?;
    } else {
        launch("supervise", &job.id)?;
    }
    status(&dir)
}
fn supervise(id: &str) -> Result<()> {
    let dir = jobdir(id)?;
    let job: Job = serde_json::from_value(fs::json_file(&dir.join("request"))?)?;
    let work = workspace();
    let before = job.capture_diff.then(|| fs::snapshot(&work));
    let result = if job.call.kind.starts_with("files.") {
        filesystem::run(&job, &work, &dir)
    } else if job.call.kind == "terminal.open" {
        terminal::execute(&job, &dir, &work)
    } else if job.call.kind == "http.request" {
        services::run(&job)
    } else {
        process::execute(&job, &dir, &work)
    };
    let mut result=result.unwrap_or_else(|e|json!({"state":"error","id":id,"code":"ExecutorError","message":e.to_string(),"finished_at":now()}));
    if let Some(before) = before {
        let (changes, complete) = fs::diff(before, fs::snapshot(&work));
        result["changes"] = json!(changes);
        result["diff_complete"] = json!(complete);
    }
    result["outputs"] = json!(fs::freeze(&work, &dir, &job));
    fs::save(&dir.join("status"), &result)
}
fn rpc(v: Value) -> Result<Value> {
    let action = v["action"].as_str().context("action")?;
    if let Some(expected) = env::var_os("ASB_POD_UID") {
        if action != "version" {
            ensure!(
                v["_native"].as_str() == expected.to_str(),
                "original Pod identity mismatch"
            );
        }
    }
    if action == "metrics" {
        return usage::sample(v["scope"].as_str().unwrap_or("guest"));
    }
    if action == "dial" {
        use std::net::ToSocketAddrs;
        let address = v["address"].as_str().context("canary address")?;
        let reachable = address
            .to_socket_addrs()
            .ok()
            .into_iter()
            .flatten()
            .take(4)
            .any(|a| std::net::TcpStream::connect_timeout(&a, Duration::from_secs(2)).is_ok());
        return Ok(json!({"reachable":reachable}));
    }
    if action == "bind_attachment" {
        return attachment::bind(v["sandbox"].as_str().context("sandbox ID")?);
    }
    if action == "detach" {
        return attachment::detach(v["sandbox"].as_str().context("sandbox ID")?);
    }
    if action == "version" {
        return Ok(
            json!({"version":1,"os":env::consts::OS,"shell":cfg!(target_os="linux") && Path::new("/bin/bash").is_file()}),
        );
    }
    let id = v["id"].as_str().unwrap_or("");
    if action.starts_with("shell.") {
        return shell::action(action, id, &v);
    }
    if action == "start" {
        return start(v["job"].clone());
    }
    if action == "snapshot" {
        let exclude: Vec<String> = if v["exclude"].is_null() {
            vec![]
        } else {
            serde_json::from_value(v["exclude"].clone())?
        };
        return export::workspace(&workspace(), &exclude);
    }
    if action == "purge" {
        let path = jobdir(id)?;
        if path.is_dir() {
            ensure!(
                !matches!(
                    status(&path)?["state"].as_str(),
                    Some("starting" | "running")
                ),
                "attempt is active"
            );
            stdfs::remove_dir_all(path)?;
        }
        return Ok(json!({"purged":true}));
    }
    if action == "seed" {
        return seed(&v);
    }
    let dir = jobdir(id)?;
    ensure!(dir.is_dir(), "original attempt missing");
    match action {
        "status" => status(&dir),
        "stop" => {
            fs::atomic(&dir.join("cancel"), b"stop")?;
            status(&dir)
        }
        "chunk" | "logs" => {
            let path = if action == "chunk" {
                dir.join(format!("output-{}", v["index"].as_u64().context("index")?))
            } else {
                dir.join(if v["stream"] == "stderr" {
                    "stderr"
                } else {
                    "stdout"
                })
            };
            let mut f = stdfs::File::open(path)?;
            let offset = v["offset"].as_u64().unwrap_or(0);
            ensure!(offset <= f.metadata()?.len(), "invalid cursor");
            f.seek(std::io::SeekFrom::Start(offset))?;
            let mut b = Vec::new();
            f.take(192 * 1024).read_to_end(&mut b)?;
            Ok(json!({"data":STANDARD.encode(&b),"next":offset+b.len() as u64}))
        }
        _ => bail!("unknown guest action"),
    }
}
fn seed(v: &Value) -> Result<Value> {
    let files = v["files"].as_array().context("files")?;
    for ent in files {
        let path = ent["path"].as_str().context("path")?;
        ensure!(asb_protocol::relative_path(path), "invalid seed path");
        // This is called only while provisioning a fresh, fenced workspace, before any workload is admitted.
        fs::parents(&workspace(), path)?;
        let data = STANDARD.decode(ent["base64"].as_str().context("bytes")?)?;
        ensure!(digest(&data) == ent["sha256"], "source hash mismatch");
        let mode = asb_protocol::file_mode(ent.get("mode"))?;
        #[cfg(not(unix))]
        let _ = mode;
        let mut f = fs::open(&workspace(), path, true)?;
        f.set_len(0)?;
        f.write_all(&data)?;
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::PermissionsExt;
            let root = unsafe { libc::geteuid() } == 0;
            let uid = env::var("ASB_WORK_UID")
                .ok()
                .map(|s| s.parse::<u32>())
                .transpose()?
                .unwrap_or(65534);
            ensure!(uid != 0, "unprivileged workspace owner required");
            // Seed retries can find a file already owned by the workload. Restore its
            // metadata through this anchored descriptor before handing it back.
            if root {
                ensure!(
                    unsafe { libc::fchown(f.as_raw_fd(), 0, 0) } == 0,
                    "source metadata ownership"
                );
            }
            f.set_permissions(stdfs::Permissions::from_mode(mode))?;
            if root {
                ensure!(
                    unsafe { libc::fchown(f.as_raw_fd(), uid, uid) } == 0,
                    "source file ownership"
                );
            }
        }
        f.sync_all()?;
    }
    Ok(json!({"seeded":files.len()}))
}
fn run() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("rpc-bound") => {
            let id = args
                .get(2)
                .filter(|s| safe_id(s))
                .context("attachment ID")?;
            let private = state().join("attachments").join(id);
            // Startup runs before threads are created. Each borrowed host handle has its own ledger.
            unsafe {
                env::set_var("ASB_STATE", private);
            }
            println!("{}", rpc(input()?)?);
        }
        Some("rpc") => {
            let answer = rpc(input()?)?;
            println!("{}", serde_json::to_string(&answer)?);
        }
        Some("rpc64") => {
            let request =
                serde_json::from_slice(&STANDARD.decode(args.get(2).context("request")?)?)?;
            println!("{}", rpc(request)?);
        }
        Some("bridge64") => {
            let request: asb_protocol::channels::BridgeRequest =
                serde_json::from_slice(&STANDARD.decode(args.get(2).context("stream request")?)?)?;
            bridge::serve(request, std::io::stdin(), std::io::stdout())?;
        }
        Some("rpc-file") => {
            let key = args.get(2).context("request file")?;
            ensure!(safe_id(key), "invalid request path");
            let file = state().join(key);
            let request = fs::json_file(&file)?;
            stdfs::remove_file(file)?;
            println!("{}", rpc(request)?);
        }
        Some("install") => {
            let target = args.get(2).context("destination")?;
            stdfs::copy(env::current_exe()?, target)?;
        }
        Some("supervise") => supervise(args.get(2).context("id")?)?,
        Some("shell-worker") => shell::serve(args.get(2).context("id")?)?,
        Some("vsock") => vsock::serve()?,
        Some("hold") => {
            private_dir(&state())?;
            stdfs::create_dir_all(workspace())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if env::var("ASB_WORKSPACE_READONLY").ok().as_deref() != Some("true") {
                    stdfs::set_permissions(workspace(), stdfs::Permissions::from_mode(0o1777))?;
                }
            }
            loop {
                #[cfg(unix)]
                unsafe {
                    let mut status = 0;
                    while libc::waitpid(-1, &mut status, libc::WNOHANG) > 0 {}
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        }
        _ => bail!("expected hold or rpc"),
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e:#}");
        std::process::exit(1);
    }
}
