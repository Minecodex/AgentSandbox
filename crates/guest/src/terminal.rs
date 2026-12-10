use anyhow::{Result, bail};
use asb_protocol::Job;
use serde_json::Value;
use std::path::Path;
#[cfg(not(target_os = "linux"))]
pub fn execute(_: &Job, _: &Path, _: &Path) -> Result<Value> {
    bail!("PTY is unsupported on this operating system")
}
#[cfg(target_os = "linux")]
pub use linux::execute;
#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use anyhow::{Context, ensure};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::json;
    use std::{
        collections::VecDeque,
        fs::{self, File},
        io::{BufRead, BufReader, Read, Write},
        net::{Shutdown, TcpListener, TcpStream},
        os::fd::{AsRawFd, FromRawFd},
        os::unix::process::CommandExt,
        process::{Command, Stdio},
        sync::{
            Arc, Condvar, Mutex,
            atomic::{AtomicUsize, Ordering},
        },
        time::{Duration, Instant},
    };
    struct State {
        chunks: VecDeque<(u64, Vec<u8>)>,
        end: u64,
        closed: bool,
    }
    type Replay = Arc<(Mutex<State>, Condvar)>;
    fn line(reader: &mut BufReader<TcpStream>) -> Result<Value> {
        let mut bytes = vec![];
        reader.take(65537).read_until(b'\n', &mut bytes)?;
        ensure!(
            !bytes.is_empty() && bytes.len() <= 65536 && bytes.last() == Some(&b'\n'),
            "invalid terminal frame"
        );
        Ok(serde_json::from_slice(&bytes)?)
    }
    fn frame(socket: &mut TcpStream, value: Value) -> Result<()> {
        socket.write_all(value.to_string().as_bytes())?;
        socket.write_all(b"\n")?;
        socket.flush()?;
        Ok(())
    }
    fn connection(
        mut socket: TcpStream,
        replay: Replay,
        master: Arc<Mutex<File>>,
        secret: String,
        slots: Arc<AtomicUsize>,
    ) -> Result<()> {
        struct Slot(Arc<AtomicUsize>);
        impl Drop for Slot {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::Relaxed);
            }
        }
        let _slot = Slot(slots);
        socket.set_read_timeout(Some(Duration::from_secs(5)))?;
        socket.set_write_timeout(Some(Duration::from_secs(5)))?;
        let mut reader = BufReader::new(socket.try_clone()?);
        let hello = line(&mut reader)?;
        ensure!(
            hello["secret"].as_str() == Some(&secret),
            "invalid terminal channel"
        );
        let readonly = hello["read_only"] == true;
        let mut cursor = hello["cursor"].as_u64().unwrap_or(0);
        socket.set_read_timeout(None)?;
        let input_master = master.clone();
        let input_replay = replay.clone();
        let input_socket = socket.try_clone()?;
        std::thread::spawn(move || {
            let mut run = || -> Result<()> {
                loop {
                    let v = line(&mut reader)?;
                    if readonly {
                        continue;
                    }
                    match v["type"].as_str() {
                        Some("input") => {
                            let bytes = STANDARD
                                .decode(v["data_base64"].as_str().context("input bytes")?)?;
                            ensure!(bytes.len() <= 32768, "terminal input limit");
                            let mut writer = input_master.lock().unwrap();
                            let until = Instant::now() + Duration::from_secs(2);
                            let mut offset = 0;
                            while offset < bytes.len() {
                                match writer.write(&bytes[offset..]) {
                                    Ok(0) => bail!("terminal closed"),
                                    Ok(n) => offset += n,
                                    Err(e)
                                        if e.kind() == std::io::ErrorKind::WouldBlock
                                            && Instant::now() < until =>
                                    {
                                        std::thread::sleep(Duration::from_millis(5))
                                    }
                                    Err(e) => return Err(e.into()),
                                }
                            }
                        }
                        Some("resize") => {
                            let cols = v["cols"].as_u64().context("columns")?;
                            let rows = v["rows"].as_u64().context("rows")?;
                            ensure!(
                                (1..=1000).contains(&cols) && (1..=1000).contains(&rows),
                                "invalid terminal dimensions"
                            );
                            let size = libc::winsize {
                                ws_row: rows as u16,
                                ws_col: cols as u16,
                                ws_xpixel: 0,
                                ws_ypixel: 0,
                            };
                            ensure!(
                                unsafe {
                                    libc::ioctl(
                                        input_master.lock().unwrap().as_raw_fd(),
                                        libc::TIOCSWINSZ,
                                        &size,
                                    )
                                } == 0,
                                "terminal resize failed"
                            );
                        }
                        Some("interrupt") => {
                            input_master.lock().unwrap().write_all(b"\x03")?;
                        }
                        Some("disconnect") => break,
                        _ => bail!("unknown terminal input"),
                    }
                    if input_replay.0.lock().unwrap().closed {
                        break;
                    }
                }
                Ok(())
            };
            let _ = run();
            let _ = input_socket.shutdown(Shutdown::Both);
        });
        loop {
            let (mut batch, closed, end, base) = {
                let (s, cv) = (&replay.0, &replay.1);
                let mut state = s.lock().unwrap();
                if cursor == state.end && !state.closed {
                    state = cv
                        .wait_timeout(state, Duration::from_millis(300))
                        .unwrap()
                        .0;
                }
                let base = state.chunks.front().map(|x| x.0).unwrap_or(state.end);
                let values = state
                    .chunks
                    .iter()
                    .filter(|(offset, b)| *offset + b.len() as u64 > cursor)
                    .cloned()
                    .collect::<Vec<_>>();
                (values, state.closed, state.end, base)
            };
            if cursor < base || cursor > end {
                frame(
                    &mut socket,
                    json!({"type":"gap","requested_cursor":cursor,"available_from":base,"cursor":base}),
                )?;
                cursor = base;
            }
            for (offset, bytes) in batch.drain(..) {
                let skip = cursor.saturating_sub(offset).min(bytes.len() as u64) as usize;
                let data = &bytes[skip..];
                if !data.is_empty() {
                    let next = offset + bytes.len() as u64;
                    frame(
                        &mut socket,
                        json!({"type":"output","cursor":cursor,"next_cursor":next,"data_base64":STANDARD.encode(data)}),
                    )?;
                    cursor = next;
                }
            }
            if closed && cursor >= end {
                frame(&mut socket, json!({"type":"exit","cursor":end}))?;
                break;
            }
            // Detect a disconnected reader even when a terminal is silent.
            frame(&mut socket, json!({"type":"heartbeat","cursor":cursor}))?;
        }
        let _ = socket.shutdown(Shutdown::Both);
        Ok(())
    }
    pub fn execute(job: &Job, dir: &Path, work: &Path) -> Result<Value> {
        ensure!(
            unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } == 0,
            "terminal subreaper unavailable"
        );
        let (mut master_fd, mut slave_fd) = (-1, -1);
        let size = libc::winsize {
            ws_row: 24,
            ws_col: 80,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        ensure!(
            unsafe {
                libc::openpty(
                    &mut master_fd,
                    &mut slave_fd,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    &size,
                )
            } == 0,
            "PTY allocation failed"
        );
        let master = unsafe { File::from_raw_fd(master_fd) };
        let slave = unsafe { File::from_raw_fd(slave_fd) };
        unsafe {
            libc::fcntl(master_fd, libc::F_SETFL, libc::O_NONBLOCK);
            libc::fcntl(master_fd, libc::F_SETFD, libc::FD_CLOEXEC);
            libc::fcntl(slave_fd, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        let mut cmd = if let Some(argv) = &job.call.argv {
            let mut c = Command::new(&argv[0]);
            c.args(&argv[1..]);
            c
        } else {
            let mut c = Command::new("/bin/bash");
            c.args(["--noprofile", "--norc", "-i"]);
            c
        };
        let cwd = job.call.cwd.as_deref().unwrap_or("/workspace");
        let cwd = work
            .join(
                cwd.strip_prefix("/workspace/")
                    .unwrap_or(if cwd == "/workspace" { "" } else { cwd }),
            )
            .canonicalize()?;
        ensure!(cwd.starts_with(work.canonicalize()?), "outside workspace");
        crate::process::configure_mode(&mut cmd, &cwd, true)?;
        cmd.envs(&job.call.envs).env("TERM", "xterm-256color");
        cmd.stdin(Stdio::from(slave.try_clone()?))
            .stdout(Stdio::from(slave.try_clone()?))
            .stderr(Stdio::from(slave.try_clone()?));
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = cmd.spawn()?;
        drop(slave);
        let started = asb_protocol::now();
        crate::fs::save(
            &dir.join("status"),
            &json!({"id":job.id,"state":"running","started_at":started,"pty":true}),
        )?;
        let replay: Replay = Arc::new((
            Mutex::new(State {
                chunks: VecDeque::new(),
                end: 0,
                closed: false,
            }),
            Condvar::new(),
        ));
        let master = Arc::new(Mutex::new(master));
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let secret = format!("{}{}", asb_protocol::new_id(), asb_protocol::new_id());
        crate::fs::save(
            &dir.join("terminal.channel"),
            &json!({"address":listener.local_addr()?.to_string(),"secret":secret}),
        )?;
        let mut output = File::create(dir.join("stdout"))?;
        File::create(dir.join("stderr"))?;
        let mut stored = 0usize;
        let slots = Arc::new(AtomicUsize::new(0));
        let clock = Instant::now();
        let mut stop = false;
        let mut exit = None;
        let mut buffer = [0; 16384];
        let mut destinations = std::collections::BTreeSet::new();
        let mut last_sample: Option<Instant> = None;
        loop {
            if last_sample.is_none_or(|at| at.elapsed() > Duration::from_millis(200)) {
                crate::sockets::sample(&crate::process::children(), &mut destinations);
                last_sample = Some(Instant::now());
            }
            while let Ok((socket, _)) = listener.accept() {
                if slots.fetch_add(1, Ordering::Relaxed) >= 8 {
                    slots.fetch_sub(1, Ordering::Relaxed);
                    drop(socket);
                    continue;
                }
                let (r, m, s, slots) = (
                    replay.clone(),
                    master.clone(),
                    secret.clone(),
                    slots.clone(),
                );
                std::thread::spawn(move || {
                    let _ = connection(socket, r, m, s, slots);
                });
            }
            loop {
                let read = master.lock().unwrap().read(&mut buffer);
                match read {
                    Ok(0) => break,
                    Ok(n) => {
                        let keep = n.min((4 * 1024 * 1024usize).saturating_sub(stored));
                        output.write_all(&buffer[..keep])?;
                        stored += keep;
                        let mut state = replay.0.lock().unwrap();
                        let offset = state.end;
                        state.end += n as u64;
                        state.chunks.push_back((offset, buffer[..n].to_vec()));
                        while state
                            .chunks
                            .front()
                            .is_some_and(|(offset, _)| state.end - offset > 1024 * 1024)
                        {
                            state.chunks.pop_front();
                        }
                        replay.1.notify_all();
                    }
                    Err(e) if matches!(e.raw_os_error(), Some(libc::EIO | libc::EAGAIN)) => break,
                    Err(e) => return Err(e.into()),
                }
            }
            stop |= dir.join("cancel").exists()
                || job
                    .timeout_ms
                    .is_some_and(|t| clock.elapsed().as_millis() >= t as u128);
            if stop {
                crate::process::stop_owned_children()?;
            }
            if exit.is_none() {
                exit = child.try_wait()?;
            }
            if exit.is_some() {
                let mut status = 0;
                while unsafe { libc::waitpid(-1, &mut status, libc::WNOHANG) } > 0 {}
                if crate::process::children().is_empty() {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut state = replay.0.lock().unwrap();
        state.closed = true;
        replay.1.notify_all();
        let end = state.end;
        drop(state);
        output.sync_data()?;
        let _ = fs::remove_file(dir.join("terminal.channel"));
        let code = exit.and_then(|v| v.code());
        Ok(
            json!({"id":job.id,"state":if stop{"cancelled"}else if code==Some(0){"succeeded"}else{"failed"},"exit_code":code,"started_at":started,"finished_at":asb_protocol::now(),"remote_exit_confirmed":true,"pty":true,"network_destinations":destinations,"terminal_cursor":end,"terminal_log_truncated":end>4194304,"stdout":crate::fs::preview(&dir.join("stdout")),"stderr":""}),
        )
    }
}
