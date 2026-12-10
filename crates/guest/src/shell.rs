use crate::{fs as safe, jobdir, launch, private_dir, process, state, workspace};
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::{Job, now, safe_id};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
fn session(id: &str) -> Result<PathBuf> {
    ensure!(
        cfg!(target_os = "linux") && safe_id(id),
        "persistent Bash unavailable"
    );
    Ok(state().join("shells").join(id))
}
pub fn action(action: &str, id: &str, v: &Value) -> Result<Value> {
    let dir = session(id)?;
    match action {
        "shell.open" => {
            ensure!(Path::new("/bin/bash").is_file(), "Bash unavailable");
            private_dir(&state().join("shells"))?;
            match fs::create_dir(&dir) {
                Ok(()) => {
                    safe::save(
                        &dir.join("view"),
                        &json!({"session_id":id,"state":"opening","cwd":v["cwd"]}),
                    )?;
                    let envs: std::collections::BTreeMap<String, String> = if v["envs"].is_null() {
                        Default::default()
                    } else {
                        serde_json::from_value(v["envs"].clone())?
                    };
                    ensure!(asb_protocol::valid_envs(&envs), "invalid Shell environment");
                    safe::save(&dir.join("environment"), &json!(envs))?;
                    launch("shell-worker", id)?;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
        "shell.close" => {
            safe::atomic(&dir.join("close"), b"1")?;
        }
        "shell.status" => {}
        _ => bail!("invalid shell action"),
    }
    safe::json_file(&dir.join("view"))
}
pub fn enqueue(job: &Job, job_dir: &Path) -> Result<()> {
    let dir = session(job.call.shell_session_id.as_deref().context("shell id")?)?;
    ensure!(
        safe::json_file(&dir.join("view"))?["state"] == "open" && !dir.join("close").exists(),
        "Shell is unavailable"
    );
    safe::atomic(&job_dir.join("shell"), dir.to_string_lossy().as_bytes())?;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join("next"))?;
    f.write_all(job.id.as_bytes())?;
    f.sync_all()?;
    Ok(())
}
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}
fn stop_group(_pid: u32) {
    #[cfg(target_os = "linux")]
    {
        let _ = process::stop_owned_children();
    }
}
pub fn serve(id: &str) -> Result<()> {
    #[cfg(target_os = "linux")]
    ensure!(
        unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } == 0,
        "Shell subreaper unavailable"
    );
    let dir = session(id)?;
    let view = safe::json_file(&dir.join("view"))?;
    let work = workspace().canonicalize()?;
    let cwd = view["cwd"].as_str().unwrap_or("/workspace");
    let cwd = work
        .join(cwd.trim_start_matches("/workspace").trim_start_matches('/'))
        .canonicalize()?;
    ensure!(cwd.starts_with(&work), "directory outside workspace");
    let mut cmd = Command::new("/bin/bash");
    cmd.args(["--noprofile", "--norc"]);
    process::configure(&mut cmd, &cwd)?;
    if dir.join("environment").exists() {
        let envs: std::collections::BTreeMap<String, String> =
            serde_json::from_value(safe::json_file(&dir.join("environment"))?)?;
        cmd.envs(envs);
    }
    let mut bash = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = bash.stdin.take().unwrap();
    let (send, recv) = mpsc::sync_channel(128);
    fn stream(
        r: impl std::io::Read + Send + 'static,
        tx: mpsc::SyncSender<(bool, Vec<u8>)>,
        err: bool,
    ) {
        thread::spawn(move || {
            let mut reader = BufReader::new(r);
            loop {
                let mut b = Vec::new();
                use std::io::Read;
                match (&mut reader).take(8192).read_until(b'\n', &mut b) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send((err, b)).is_err() {
                            break;
                        }
                    }
                }
            }
        });
    }
    stream(bash.stdout.take().unwrap(), send.clone(), false);
    stream(bash.stderr.take().unwrap(), send, true);
    let mut cwd_str = cwd.to_string_lossy().to_string();
    safe::save(
        &dir.join("view"),
        &json!({"session_id":id,"state":"open","cwd":cwd_str}),
    )?;
    while !dir.join("close").exists() && bash.try_wait()?.is_none() {
        let Ok(next) = fs::read_to_string(dir.join("next")) else {
            thread::sleep(Duration::from_millis(40));
            continue;
        };
        if !safe_id(&next) {
            thread::sleep(Duration::from_millis(10));
            continue;
        }
        let dest = jobdir(&next)?;
        let job: Job = serde_json::from_value(safe::json_file(&dest.join("request"))?)?;
        let started = now();
        safe::save(
            &dest.join("status"),
            &json!({"state":"running","id":next,"started_at":started}),
        )?;
        let before = job.capture_diff.then(|| safe::snapshot(&work));
        let marker = asb_protocol::new_id();
        let cd = job
            .call
            .cwd
            .as_deref()
            .map(|s| {
                format!(
                    "builtin cd -- {} && ",
                    quote(
                        &work
                            .join(s.trim_start_matches("/workspace").trim_start_matches('/'))
                            .to_string_lossy()
                    )
                )
            })
            .unwrap_or_default();
        let env_prefix = job
            .call
            .envs
            .iter()
            .map(|(k, v)| format!("{k}={} ", quote(v)))
            .collect::<String>();
        writeln!(
            stdin,
            "{cd}{env_prefix}builtin eval {}; __asb_exit=$?; builtin wait; builtin printf '\\n{} %d %s\\n' \"$__asb_exit\" \"$PWD\"; builtin printf '\\n{}\\n' >&2",
            quote(job.call.command.as_deref().unwrap_or("")),
            marker,
            marker
        )?;
        stdin.flush()?;
        let mut streams = [Vec::new(), Vec::new()];
        let mut exit = None;
        let mut err_end = false;
        let mut cancelled = false;
        let timer = Instant::now();
        while exit.is_none() || !err_end {
            if dir.join("close").exists()
                || dest.join("cancel").exists()
                || job
                    .timeout_ms
                    .is_some_and(|t| timer.elapsed().as_millis() >= t as u128)
            {
                stop_group(bash.id());
                let _ = bash.wait();
                cancelled = true;
                break;
            }
            match recv.recv_timeout(Duration::from_millis(35)) {
                Ok((err, b)) => {
                    let line = String::from_utf8_lossy(&b);
                    if err && line.trim_end() == marker {
                        err_end = true;
                        continue;
                    }
                    if !err {
                        if let Some(v) = line.trim_end().strip_prefix(&format!("{marker} ")) {
                            if let Some((code, cwd)) = v.split_once(' ') {
                                exit = code.parse::<i32>().ok();
                                cwd_str = cwd.to_string();
                                continue;
                            }
                        }
                    }
                    let buffer = &mut streams[usize::from(err)];
                    let keep = b.len().min(65536usize.saturating_sub(buffer.len()));
                    buffer.extend_from_slice(&b[..keep]);
                }
                Err(mpsc::RecvTimeoutError::Timeout) if bash.try_wait()?.is_none() => continue,
                Err(_) => break,
            }
        }
        #[cfg(target_os = "linux")]
        while process::children().iter().any(|p| *p != bash.id() as i32) {
            if dir.join("close").exists()
                || dest.join("cancel").exists()
                || job
                    .timeout_ms
                    .is_some_and(|t| timer.elapsed().as_millis() >= t as u128)
            {
                process::stop_owned_children()?;
                cancelled = true;
            }
            for pid in process::children() {
                if pid != bash.id() as i32 {
                    let mut status = 0;
                    unsafe {
                        libc::waitpid(pid, &mut status, libc::WNOHANG);
                    }
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
        let mut result = json!({"state":if cancelled{"cancelled"}else if exit==Some(0){"succeeded"}else if exit.is_some(){"failed"}else{"unknown"},
            "id":next,"started_at":started,"finished_at":now(),"exit_code":exit,"remote_exit_confirmed":exit.is_some()||cancelled,
            "stdout":String::from_utf8_lossy(&streams[0]).trim_end_matches('\n'),"stderr":String::from_utf8_lossy(&streams[1]).trim_end_matches('\n'),"cwd":cwd_str});
        if let Some(b) = before {
            let (d, complete) = safe::diff(b, safe::snapshot(&work));
            result["changes"] = json!(d);
            result["diff_complete"] = json!(complete);
        }
        result["outputs"] = json!(safe::freeze(&work, &dest, &job));
        fs::remove_file(dir.join("next"))?;
        safe::save(&dest.join("status"), &result)?;
        if cancelled || exit.is_none() {
            break;
        }
        safe::save(
            &dir.join("view"),
            &json!({"session_id":id,"state":"open","cwd":cwd_str}),
        )?;
    }
    stop_group(bash.id());
    let _ = bash.wait();
    safe::save(
        &dir.join("view"),
        &json!({"session_id":id,"state":"closed","cwd":""}),
    )
}
