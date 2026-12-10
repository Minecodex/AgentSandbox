#[cfg(not(windows))]
use crate::fs as safe;
use anyhow::Result;
#[cfg(not(windows))]
use anyhow::ensure;
#[cfg(not(windows))]
use asb_protocol::Job;
#[cfg(not(windows))]
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    process::Command,
    thread,
};
#[cfg(not(windows))]
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
pub fn configure(cmd: &mut Command, cwd: &Path) -> Result<()> {
    configure_mode(cmd, cwd, false)
}
pub fn configure_mode(cmd: &mut Command, cwd: &Path, _terminal: bool) -> Result<()> {
    cmd.current_dir(cwd)
        .env_clear()
        .env(
            "PATH",
            if cfg!(windows) {
                r"C:\Windows\System32;C:\Windows\System32\WindowsPowerShell\v1.0"
            } else {
                "/usr/local/bin:/usr/bin:/bin"
            },
        )
        .env("HOME", cwd);
    #[cfg(windows)]
    cmd.env(
        "SystemRoot",
        std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()),
    );
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        if !_terminal {
            cmd.process_group(0);
        }
        if unsafe { libc::geteuid() } == 0 {
            let uid = std::env::var("ASB_WORK_UID")
                .ok()
                .and_then(|x| x.parse().ok())
                .unwrap_or(65534);
            ensure!(uid != 0, "workload uid must be unprivileged");
            unsafe {
                cmd.pre_exec(move || {
                    if libc::setgroups(0, std::ptr::null()) < 0
                        || libc::setgid(uid) < 0
                        || libc::setuid(uid) < 0
                    {
                        return Err(std::io::Error::last_os_error());
                    }
                    if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
    }
    Ok(())
}
pub fn pump(mut src: impl Read + Send + 'static, file: fs::File) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut file = file;
        let mut bytes = 0usize;
        let mut buf = [0; 8192];
        while let Ok(n) = src.read(&mut buf) {
            if n == 0 {
                break;
            }
            let keep = n.min((4 * 1024 * 1024usize).saturating_sub(bytes));
            if keep > 0 && file.write_all(&buf[..keep]).is_err() {
                break;
            }
            bytes = bytes.saturating_add(n);
        }
        let _ = file.sync_data();
    })
}
#[cfg(target_os = "linux")]
pub(crate) fn children() -> Vec<i32> {
    let me = std::process::id() as i32;
    let mut tree: Vec<(i32, i32)> = Vec::new();
    if let Ok(proc) = fs::read_dir("/proc") {
        for ent in proc.flatten() {
            if let Ok(pid) = ent.file_name().to_string_lossy().parse::<i32>() {
                if let Ok(stat) = fs::read_to_string(ent.path().join("stat")) {
                    if let Some((_, rest)) = stat.rsplit_once(") ") {
                        if let Some(parent) =
                            rest.split_whitespace().nth(1).and_then(|v| v.parse().ok())
                        {
                            tree.push((pid, parent));
                        }
                    }
                }
            }
        }
    }
    let mut ids = vec![me];
    let mut i = 0;
    while i < ids.len() {
        let parent = ids[i];
        for &(pid, ppid) in &tree {
            if ppid == parent && !ids.contains(&pid) {
                ids.push(pid);
            }
        }
        i += 1;
    }
    ids.remove(0);
    ids
}
#[cfg(target_os = "linux")]
pub(crate) fn stop_owned_children() -> Result<()> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    for pid in children() {
        let raw = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) } as i32;
        if raw < 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() == Some(libc::ESRCH) {
                continue;
            }
            return Err(e.into());
        }
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };
        if !children().contains(&pid) {
            continue;
        }
        let rc = unsafe {
            libc::syscall(
                libc::SYS_pidfd_send_signal,
                fd.as_raw_fd(),
                libc::SIGKILL,
                std::ptr::null::<libc::siginfo_t>(),
                0,
            )
        };
        if rc < 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::ESRCH) {
                return Err(e.into());
            }
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn execute(job: &Job, dir: &Path, work: &Path) -> Result<Value> {
    #[cfg(target_os = "linux")]
    ensure!(
        unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } == 0,
        "subreaper unavailable"
    );
    let c = &job.call;
    let mut cmd = if let Some(args) = &c.argv {
        let mut p = Command::new(&args[0]);
        p.args(&args[1..]);
        p
    } else {
        let mut p = if cfg!(windows) {
            Command::new("powershell.exe")
        } else {
            Command::new("/bin/sh")
        };
        p.args(if cfg!(windows) {
            vec!["-NoProfile", "-NonInteractive", "-Command"]
        } else {
            vec!["-c"]
        });
        p.arg(c.command.as_deref().unwrap_or(""));
        p
    };
    let path = c.cwd.as_deref().unwrap_or("/workspace");
    let cwd = work
        .join(
            path.strip_prefix("/workspace/")
                .unwrap_or(if path == "/workspace" { "" } else { path }),
        )
        .canonicalize()?;
    ensure!(cwd.starts_with(work.canonicalize()?), "outside workspace");
    configure(&mut cmd, &cwd)?;
    cmd.envs(&job.call.envs);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    let native_job = crate::winjob::Group::new(&mut cmd)?;
    let mut child = cmd.spawn()?;
    #[cfg(windows)]
    native_job.attach(&mut child)?;
    let out = pump(
        child.stdout.take().unwrap(),
        fs::File::create(dir.join("stdout"))?,
    );
    let err = pump(
        child.stderr.take().unwrap(),
        fs::File::create(dir.join("stderr"))?,
    );
    let started = asb_protocol::now();
    safe::save(
        &dir.join("status"),
        &json!({"state":"running","id":job.id,"started_at":started}),
    )?;
    let clock = Instant::now();
    let mut exit = None;
    let mut stop = false;
    let mut destinations = std::collections::BTreeSet::<String>::new();
    let mut last_sample: Option<Instant> = None;
    loop {
        #[cfg(target_os = "linux")]
        if last_sample.is_none_or(|t: Instant| t.elapsed() > Duration::from_millis(200)) {
            crate::sockets::sample(&children(), &mut destinations);
            last_sample = Some(Instant::now());
        }
        if !stop {
            stop = dir.join("cancel").exists()
                || job
                    .timeout_ms
                    .is_some_and(|t| clock.elapsed().as_millis() >= t as u128);
        }
        if stop {
            #[cfg(target_os = "linux")]
            stop_owned_children()?;
            #[cfg(windows)]
            native_job.stop();
        }
        if exit.is_none() {
            exit = child.try_wait()?;
        }
        if exit.is_some() {
            #[cfg(target_os = "linux")]
            {
                let mut status = 0;
                while unsafe { libc::waitpid(-1, &mut status, libc::WNOHANG) } > 0 {}
                if children().is_empty() {
                    break;
                }
            }
            #[cfg(windows)]
            if native_job.empty()? {
                break;
            }
        }
        thread::sleep(Duration::from_millis(30));
    }
    let _ = out.join();
    let _ = err.join();
    let code = exit.and_then(|v| v.code());
    Ok(
        json!({"state":if stop{"cancelled"}else if code==Some(0){"succeeded"}else{"failed"},"id":job.id,"exit_code":code,"started_at":started,
        "finished_at":asb_protocol::now(),"remote_exit_confirmed":true,"network_destinations":destinations,"stdout":safe::preview(&dir.join("stdout")),"stderr":safe::preview(&dir.join("stderr"))}),
    )
}

#[cfg(windows)]
pub use crate::winjob::execute;
