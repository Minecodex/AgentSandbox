#[cfg(target_os = "linux")]
pub fn serve() -> anyhow::Result<()> {
    use anyhow::{Result, ensure};
    use std::{
        fs::File,
        io::{BufRead, BufReader, Read, Write},
        mem,
        os::fd::FromRawFd,
    };
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    ensure!(fd >= 0, "vsock unavailable");
    let mut addr: libc::sockaddr_vm = unsafe { mem::zeroed() };
    addr.svm_family = libc::AF_VSOCK as _;
    addr.svm_port = 6000;
    addr.svm_cid = libc::VMADDR_CID_ANY;
    ensure!(
        unsafe {
            libc::bind(
                fd,
                (&addr as *const libc::sockaddr_vm).cast(),
                mem::size_of_val(&addr) as _,
            )
        } == 0,
        "vsock bind failed"
    );
    ensure!(unsafe { libc::listen(fd, 16) } == 0, "vsock listen failed");
    crate::private_dir(&crate::state())?;
    std::fs::create_dir_all(crate::workspace())?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(crate::workspace(), std::fs::Permissions::from_mode(0o1777))?;
    loop {
        let mut peer: libc::sockaddr_vm = unsafe { mem::zeroed() };
        let mut len = mem::size_of_val(&peer) as libc::socklen_t;
        let c = unsafe {
            libc::accept4(
                fd,
                (&mut peer as *mut libc::sockaddr_vm).cast(),
                &mut len,
                libc::SOCK_CLOEXEC,
            )
        };
        if c < 0 {
            continue;
        }
        let mut stream = unsafe { File::from_raw_fd(c) };
        if peer.svm_cid != libc::VMADDR_CID_HOST {
            continue;
        }
        std::thread::spawn(move || -> Result<()> {
            let mut bytes = vec![];
            BufReader::new(stream.try_clone()?)
                .take(24 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut bytes)?;
            ensure!(bytes.len() <= 24 * 1024 * 1024, "request too large");
            let request: serde_json::Value = serde_json::from_slice(&bytes)?;
            if request["action"] == "bridge" {
                let q = serde_json::from_value(request["target"].clone())?;
                return crate::bridge::serve(q, stream.try_clone()?, stream);
            }
            let result = crate::rpc(request)
                .unwrap_or_else(|e| serde_json::json!({"state":"error","message":e.to_string()}));
            serde_json::to_writer(&mut stream, &result)?;
            stream.write_all(b"\n")?;
            Ok(())
        });
    }
}
#[cfg(not(target_os = "linux"))]
pub fn serve() -> anyhow::Result<()> {
    anyhow::bail!("Linux vsock guest required")
}
