#[cfg(unix)]
use anyhow::Context;
use anyhow::{Result, ensure};
use asb_protocol::relative_path;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

/// Open each component relative to an already-open directory. A concurrent symlink
/// replacement by a workload must never redirect the privileged file collector.
#[cfg(unix)]
pub fn open(root: &Path, name: &str, write: bool) -> Result<File> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    ensure!(relative_path(name), "invalid workspace path");
    let mut dir = File::open(root)?;
    let mut parts = name.split('/').peekable();
    while let Some(p) = parts.next() {
        let leaf = parts.peek().is_none();
        let flags = libc::O_CLOEXEC
            | libc::O_NOFOLLOW
            | libc::O_NONBLOCK
            | if !leaf {
                libc::O_DIRECTORY | libc::O_RDONLY
            } else if write {
                libc::O_CREAT | libc::O_RDWR
            } else {
                libc::O_RDONLY
            };
        let c = CString::new(p)?;
        let fd = unsafe { libc::openat(dir.as_raw_fd(), c.as_ptr(), flags, 0o664) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        dir = unsafe { File::from_raw_fd(fd) };
        if leaf {
            use std::os::unix::fs::MetadataExt;
            let m = dir.metadata()?;
            ensure!(
                m.is_file() && m.nlink() == 1,
                "not a private regular workspace file"
            );
        }
    }
    Ok(dir)
}
#[cfg(unix)]
pub fn parents(root: &Path, name: &str) -> Result<()> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    ensure!(relative_path(name), "invalid source path");
    let mut dir = File::open(root)?;
    let components: Vec<_> = name.split('/').collect();
    for component in &components[..components.len() - 1] {
        let component = CString::new(*component)?;
        let created = unsafe { libc::mkdirat(dir.as_raw_fd(), component.as_ptr(), 0o755) } == 0;
        if !created && std::io::Error::last_os_error().kind() != std::io::ErrorKind::AlreadyExists {
            return Err(std::io::Error::last_os_error().into());
        }
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                component.as_ptr(),
                libc::O_DIRECTORY | libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        dir = unsafe { File::from_raw_fd(fd) };
        if created && unsafe { libc::geteuid() } == 0 {
            let uid = std::env::var("ASB_WORK_UID")
                .ok()
                .and_then(|n| n.parse().ok())
                .unwrap_or(65534);
            ensure!(
                unsafe { libc::fchown(fd, uid, uid) } == 0,
                "source directory ownership"
            );
        }
    }
    Ok(())
}
#[cfg(windows)]
fn guard_dirs(root: &Path, name: &str, create: bool) -> Result<(PathBuf, Vec<File>)> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    ensure!(relative_path(name), "invalid workspace path");
    let mut path = root.canonicalize()?;
    let mut guards = vec![];
    let components: Vec<_> = name.split('/').collect();
    for (i, component) in components.iter().enumerate() {
        let dir = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x02000000 | 0x00200000)
            .open(&path)?;
        ensure!(
            dir.metadata()?.is_dir() && dir.metadata()?.file_attributes() & 0x400 == 0,
            "invalid workspace directory"
        );
        guards.push(dir);
        let device = component
            .split('.')
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();
        ensure!(
            !matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !((device.starts_with("COM") || device.starts_with("LPT")) && device.len() == 4)
                && !component.ends_with([' ', '.']),
            "reserved Windows filename"
        );
        path.push(component);
        if create && i + 1 < components.len() {
            if let Err(e) = fs::create_dir(&path) {
                if e.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(e.into());
                }
            }
        }
    }
    Ok((path, guards))
}
#[cfg(windows)]
pub fn parents(root: &Path, name: &str) -> Result<()> {
    guard_dirs(root, name, true)?;
    Ok(())
}
#[cfg(windows)]
pub fn open(root: &Path, name: &str, write: bool) -> Result<File> {
    use std::os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle, GetFinalPathNameByHandleW,
    };
    let (path, _guards) = guard_dirs(root, name, false)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(write)
        .create(write)
        .custom_flags(0x00200000)
        .open(path)?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    ensure!(
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0
            && info.nNumberOfLinks == 1
            && file.metadata()?.is_file()
            && file.metadata()?.file_attributes() & 0x400 == 0,
        "ordinary workspace file required"
    );
    let mut buf = vec![0u16; 32768];
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    ensure!(
        n > 0
            && n < buf.len()
            && PathBuf::from(std::ffi::OsString::from_wide(&buf[..n]))
                .starts_with(root.canonicalize()?),
        "opened file outside workspace"
    );
    Ok(file)
}
pub fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", asb_protocol::new_id()));
    {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    #[cfg(unix)]
    File::open(path.parent().context("missing parent")?)?.sync_all()?;
    Ok(())
}
pub fn json_file(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
pub fn save(path: &Path, v: &Value) -> Result<()> {
    atomic(path, &serde_json::to_vec(v)?)
}
pub fn preview(path: &Path) -> String {
    let mut b = Vec::new();
    if let Ok(f) = File::open(path) {
        let _ = f.take(65536).read_to_end(&mut b);
    }
    String::from_utf8_lossy(&b).into_owned()
}
pub fn file_info(mut f: File, limit: u64) -> Result<(String, u64, String)> {
    ensure!(f.metadata()?.len() <= limit, "file limit");
    let mut hasher = Sha256::new();
    let mut buf = [0; 65536];
    let mut size = 0;
    let mut start = Vec::new();
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        ensure!(size <= limit, "file limit");
        hasher.update(&buf[..n]);
        let keep = (8192 - start.len()).min(n);
        start.extend_from_slice(&buf[..keep]);
    }
    Ok((
        hex::encode(hasher.finalize()),
        size,
        String::from_utf8(start).unwrap_or_default(),
    ))
}
pub struct Snapshot {
    pub files: BTreeMap<String, (String, u64, String)>,
    pub complete: bool,
}
pub fn snapshot(root: &Path) -> Snapshot {
    let mut out = Snapshot {
        files: BTreeMap::new(),
        complete: true,
    };
    let mut dirs = vec![PathBuf::new()];
    let mut visits = 0;
    let mut bytes = 0;
    while let Some(dir) = dirs.pop() {
        if dir.components().count() > 24 {
            out.complete = false;
            continue;
        }
        let Ok(entries) = fs::read_dir(root.join(&dir)) else {
            out.complete = false;
            continue;
        };
        for ent in entries.flatten() {
            visits += 1;
            if visits > 2048 || bytes > 32 * 1024 * 1024 {
                out.complete = false;
                return out;
            }
            let path = dir.join(ent.file_name());
            let name = path.to_string_lossy().replace('\\', "/");
            if let Ok(t) = ent.file_type() {
                if t.is_dir() {
                    dirs.push(path);
                } else if t.is_file() {
                    match open(root, &name, false).and_then(|f| file_info(f, 8 * 1024 * 1024)) {
                        Ok(v) => {
                            bytes += v.1;
                            out.files.insert(name, v);
                        }
                        Err(_) => out.complete = false,
                    }
                } else {
                    out.complete = false;
                }
            }
        }
    }
    out
}
pub fn diff(before: Snapshot, after: Snapshot) -> (Vec<Value>, bool) {
    let mut events = Vec::new();
    let keys: std::collections::BTreeSet<_> =
        before.files.keys().chain(after.files.keys()).collect();
    for path in keys {
        let a = before.files.get(path);
        let b = after.files.get(path);
        if a == b {
            continue;
        }
        events.push(json!({"kind":"file","path":path,"truncated":a.is_some_and(|v|v.1!=v.2.len() as u64)||b.is_some_and(|v|v.1!=v.2.len() as u64),"before":a.map(|x|&x.2),"after":b.map(|x|&x.2),
          "before_sha256":a.map(|x|&x.0),"after_sha256":b.map(|x|&x.0),"before_bytes":a.map(|x|x.1),"after_bytes":b.map(|x|x.1)}));
        if events.len() >= 64 {
            return (events, false);
        }
    }
    (events, before.complete && after.complete)
}
pub fn freeze(root: &Path, job_dir: &Path, job: &asb_protocol::Job) -> Vec<Value> {
    job.outputs.iter().enumerate().map(|(index,spec)|{
        let result=(||->Result<(String,u64)>{let mut src=open(root,&spec.path,false)?;let expected=src.metadata()?.len();ensure!(expected<=job.output_limit,"file_too_large");
            let mut to=File::create(job_dir.join(format!("output-{index}")))?;let mut h=Sha256::new();let mut total=0;let mut buf=[0;65536];
            loop{let n=src.read(&mut buf)?;if n==0{break;}total+=n as u64;ensure!(total<=job.output_limit,"file_too_large");to.write_all(&buf[..n])?;h.update(&buf[..n]);}to.sync_all()?;Ok((hex::encode(h.finalize()),total))})();
        match result{Ok((sha,size))=>json!({"path":spec.path,"status":"staged","sha256":sha,"size_bytes":size,"index":index}),Err(e)=>{
            let missing=e.downcast_ref::<std::io::Error>().is_some_and(|x|x.kind()==std::io::ErrorKind::NotFound);
            json!({"path":spec.path,"status":if missing{"missing"}else{"failed"},"reason_code":if missing{"file_missing"}else if e.to_string()=="file_too_large"{"file_too_large"}else{"staging_failed"}})
        }}
    }).collect()
}
