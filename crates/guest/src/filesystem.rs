use anyhow::{Context, Result, bail, ensure};
use asb_protocol::{FileOptions, Job, digest, now, relative_path};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

// All traversal stays relative to open directories. Never let the privileged
// executor follow a workload-controlled symlink, including during tree removal.
struct Dir {
    file: File,
    path: PathBuf,
    #[cfg(windows)]
    guards: Vec<File>,
}
impl Dir {
    fn open(root: &Path) -> Result<Self> {
        #[cfg(unix)]
        let file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(root)?
        };
        #[cfg(windows)]
        let file = {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
            let f = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .custom_flags(0x02000000 | 0x00200000)
                .open(root)?;
            ensure!(
                f.metadata()?.file_attributes() & 0x400 == 0,
                "reparse directory"
            );
            f
        };
        Self::from_file(file, root.to_path_buf(), vec![])
    }
    fn from_file(file: File, path: PathBuf, guards: Vec<File>) -> Result<Self> {
        ensure!(file.metadata()?.is_dir(), "not a directory");
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let _ = (path, guards);
            let path = PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()));
            Ok(Self { file, path })
        }
        #[cfg(windows)]
        {
            Ok(Self { file, path, guards })
        }
    }
    fn child(&self, name: &str) -> Result<Self> {
        #[cfg(unix)]
        {
            use std::{
                ffi::CString,
                os::fd::{AsRawFd, FromRawFd},
            };
            let name = CString::new(name)?;
            let fd = unsafe {
                libc::openat(
                    self.file.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            Self::from_file(unsafe { File::from_raw_fd(fd) }, PathBuf::new(), vec![])
        }
        #[cfg(windows)]
        {
            let mut child = Self::open(&self.path.join(name))?;
            child.guards = self
                .guards
                .iter()
                .map(File::try_clone)
                .collect::<std::io::Result<_>>()?;
            child.guards.push(self.file.try_clone()?);
            Ok(child)
        }
    }
    fn walk(root: &Path, name: &str) -> Result<Self> {
        ensure!(name == "." || relative_path(name), "invalid directory path");
        let mut dir = Self::open(root)?;
        if name != "." {
            for part in name.split('/') {
                dir = dir.child(part)?;
            }
        }
        Ok(dir)
    }
    fn parent(root: &Path, name: &str) -> Result<(Self, String)> {
        ensure!(relative_path(name), "invalid workspace path");
        let (parent, leaf) = name.rsplit_once('/').unwrap_or((".", name));
        Ok((Self::walk(root, parent)?, leaf.into()))
    }
    fn names(&self) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for ent in fs::read_dir(&self.path)? {
            out.push(
                ent?.file_name()
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("non UTF-8 filename"))?,
            );
            ensure!(out.len() <= 100_000, "directory entry limit");
        }
        out.sort();
        Ok(out)
    }
    fn rename(&self, from: &str, target: &Self, to: &str) -> Result<()> {
        #[cfg(unix)]
        {
            use std::{ffi::CString, os::fd::AsRawFd};
            let from = CString::new(from)?;
            let to = CString::new(to)?;
            ensure!(
                unsafe {
                    libc::renameat(
                        self.file.as_raw_fd(),
                        from.as_ptr(),
                        target.file.as_raw_fd(),
                        to.as_ptr(),
                    )
                } == 0,
                "rename: {}",
                std::io::Error::last_os_error()
            );
            Ok(())
        }
        #[cfg(windows)]
        {
            fs::rename(self.path.join(from), target.path.join(to))?;
            Ok(())
        }
    }
    fn unlink(&self, name: &str, directory: bool) -> Result<()> {
        #[cfg(unix)]
        {
            use std::{ffi::CString, os::fd::AsRawFd};
            let name = CString::new(name)?;
            ensure!(
                unsafe {
                    libc::unlinkat(
                        self.file.as_raw_fd(),
                        name.as_ptr(),
                        if directory { libc::AT_REMOVEDIR } else { 0 },
                    )
                } == 0,
                "remove: {}",
                std::io::Error::last_os_error()
            );
            Ok(())
        }
        #[cfg(windows)]
        {
            if directory {
                fs::remove_dir(self.path.join(name))?;
            } else {
                fs::remove_file(self.path.join(name))?;
            }
            Ok(())
        }
    }
    fn mkdir(&self, name: &str, mode: u32) -> Result<()> {
        #[cfg(unix)]
        {
            use std::{ffi::CString, os::fd::AsRawFd};
            let n = CString::new(name)?;
            ensure!(
                unsafe { libc::mkdirat(self.file.as_raw_fd(), n.as_ptr(), mode as libc::mode_t) }
                    == 0,
                "mkdir: {}",
                std::io::Error::last_os_error()
            );
            let dir = self.child(name)?;
            permissions(&dir.file, mode)?;
            ownership(&dir.file)?;
            Ok(())
        }
        #[cfg(windows)]
        {
            let _ = mode;
            fs::create_dir(self.path.join(name))?;
            Ok(())
        }
    }
}
fn ownership(file: &File) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        if unsafe { libc::geteuid() } == 0 {
            let uid = std::env::var("ASB_WORK_UID")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(65534);
            ensure!(
                unsafe { libc::fchown(file.as_raw_fd(), uid, uid) } == 0,
                "file ownership"
            );
        }
    }
    #[cfg(windows)]
    let _ = file;
    Ok(())
}
fn permissions(file: &File, mode: u32) -> Result<()> {
    #[cfg(target_os = "linux")]
    struct FsIdentity(libc::uid_t);
    #[cfg(target_os = "linux")]
    impl Drop for FsIdentity {
        fn drop(&mut self) {
            unsafe {
                libc::setfsuid(self.0);
            }
        }
    }
    #[cfg(target_os = "linux")]
    let _identity = {
        use std::os::unix::fs::MetadataExt;
        let old = unsafe { libc::setfsuid(!0) } as libc::uid_t;
        let owner = file.metadata()?.uid();
        if unsafe { libc::geteuid() } == 0 && old != owner {
            unsafe {
                libc::setfsuid(owner);
            }
            let guard = FsIdentity(old);
            ensure!(
                unsafe { libc::setfsuid(!0) } as libc::uid_t == owner,
                "file owner identity unavailable"
            );
            Some(guard)
        } else {
            None
        }
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    #[cfg(windows)]
    {
        let _ = (file, mode);
        bail!("POSIX permissions unsupported / 不支持 POSIX 权限");
    }
    #[allow(unreachable_code)]
    Ok(())
}
fn file_version(m: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        digest(format!(
            "{}:{}:{}:{}:{}:{}:{}",
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec()
        ))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        digest(format!(
            "{}:{}:{}",
            m.len(),
            m.creation_time(),
            m.last_write_time()
        ))
    }
}
fn entry(dir: &Dir, name: &str, path: &str) -> Result<Value> {
    let m = fs::symlink_metadata(dir.path.join(name))?;
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        m.permissions().mode() & 0o777
    };
    #[cfg(windows)]
    let mode = Value::Null;
    Ok(
        json!({"path":path,"name":name,"version":file_version(&m),"type":if m.is_symlink(){"symlink"}else if m.is_dir(){"directory"}else if m.is_file(){"file"}else{"special"},"size_bytes":m.len(),"mode":mode,"modified_at":m.modified().ok().map(chrono::DateTime::<chrono::Utc>::from)}),
    )
}
pub(crate) fn glob(pattern: &str, text: &str) -> bool {
    let p: Vec<_> = pattern.chars().collect();
    let s: Vec<_> = text.chars().collect();
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < s.len() {
        if i < p.len() && (p[i] == '?' || p[i] == s[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            i += 1;
            mark = j;
        } else if let Some(n) = star {
            i = n + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    while i < p.len() && p[i] == '*' {
        i += 1;
    }
    i == p.len()
}
fn listing(root: &Path, name: &str, o: &FileOptions, search: bool) -> Result<Value> {
    let mut todo = vec![(Dir::walk(root, name)?, String::new(), 0u32)];
    let mut entries = vec![];
    let mut scanned = 0;
    let mut truncated = false;
    let depth = o.depth.unwrap_or(if search { 8 } else { 1 });
    let limit = o.limit.unwrap_or(1000).min(5000) as usize;
    while let Some((dir, prefix, level)) = todo.pop() {
        if level >= depth {
            continue;
        }
        for leaf in dir.names()? {
            scanned += 1;
            if scanned > 100_000 || entries.len() >= limit {
                truncated = true;
                break;
            }
            let path = if prefix.is_empty() {
                leaf.clone()
            } else {
                format!("{prefix}/{leaf}")
            };
            let full = if name == "." {
                path.clone()
            } else {
                format!("{name}/{path}")
            };
            let item = entry(&dir, &leaf, &full)?;
            if item["type"] == "directory" && level + 1 < depth {
                todo.push((dir.child(&leaf)?, path.clone(), level + 1));
            }
            if !search
                || glob(
                    o.pattern.as_deref().unwrap_or("*"),
                    if o.pattern.as_ref().is_some_and(|p| p.contains('/')) {
                        &path
                    } else {
                        &leaf
                    },
                )
            {
                entries.push(item);
            }
        }
        if truncated {
            break;
        }
    }
    entries.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    Ok(json!({"path":name,"entries":entries,"truncated":truncated,"scanned":scanned}))
}
fn remove(dir: &Dir, name: &str, recursive: bool, remaining: &mut usize) -> Result<()> {
    ensure!(*remaining > 0, "recursive remove entry limit");
    *remaining -= 1;
    let meta = fs::symlink_metadata(dir.path.join(name))?;
    if meta.is_dir() && !meta.is_symlink() {
        if recursive {
            let child = dir.child(name)?;
            for leaf in child.names()? {
                remove(&child, &leaf, true, remaining)?;
            }
        }
        dir.unlink(name, true)
    } else {
        dir.unlink(name, false)
    }
}
fn mutate(root: &Path, kind: &str, name: &str, o: &FileOptions) -> Result<Value> {
    if o.parents {
        crate::fs::parents(root, name)?;
    }
    let (parent, leaf) = Dir::parent(root, name)?;
    match kind {
        "files.mkdir" => match parent.mkdir(&leaf, o.mode.unwrap_or(0o755)) {
            Ok(()) => {}
            Err(e) if o.parents && parent.child(&leaf).is_ok() => {
                let _ = e;
            }
            Err(e) => return Err(e),
        },
        "files.remove" => remove(&parent, &leaf, o.recursive, &mut 100_000)?,
        "files.rename" => {
            let dest = o.destination.as_deref().context("destination")?;
            let (target, to) = Dir::parent(root, dest)?;
            ensure!(
                fs::symlink_metadata(target.path.join(&to))
                    .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
                "destination exists or cannot be inspected"
            );
            parent.rename(&leaf, &target, &to)?;
        }
        "files.chmod" => {
            let m = fs::symlink_metadata(parent.path.join(&leaf))?;
            let f = if m.is_dir() {
                parent.child(&leaf)?.file
            } else {
                crate::fs::open(&parent.path, &leaf, false)?
            };
            permissions(&f, o.mode.context("permissions")?)?;
        }
        _ => bail!("unsupported filesystem action"),
    }
    Ok(json!({"path":name,"destination":o.destination,"changed":true}))
}
fn write(root: &Path, c: &asb_protocol::Call, o: &FileOptions) -> Result<Value> {
    let name = c.path.as_deref().context("path")?;
    if o.parents {
        crate::fs::parents(root, name)?;
    }
    let (parent, leaf) = Dir::parent(root, name)?;
    #[cfg(unix)]
    let mut mode = o.mode.unwrap_or(0o644);
    let prior = match crate::fs::open(&parent.path, &leaf, false) {
        Ok(f) => {
            #[cfg(unix)]
            if o.mode.is_none() {
                use std::os::unix::fs::PermissionsExt;
                mode = f.metadata()?.permissions().mode() & 0o777;
            }
            let version = file_version(&f.metadata()?);
            Some(
                if c.expected_version.as_ref().is_some_and(|v| v != &version) {
                    crate::fs::file_info(f, 256 << 20)?.0
                } else {
                    version
                },
            )
        }
        Err(e)
            if e.downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            None
        }
        Err(e) => return Err(e),
    };
    if let Some(expected) = &c.expected_version {
        ensure!(Some(expected) == prior.as_ref(), "file version conflict");
    }
    let bytes = if let Some(data) = &o.data_base64 {
        STANDARD.decode(data)?
    } else {
        c.text
            .as_deref()
            .context("file contents")?
            .as_bytes()
            .to_vec()
    };
    ensure!(bytes.len() <= 16 * 1024 * 1024, "file write limit");
    let tmp = format!(".asb-write-{}", asb_protocol::new_id());
    let result = (|| -> Result<()> {
        let mut f = crate::fs::open(&parent.path, &tmp, true)?;
        f.write_all(&bytes)?;
        #[cfg(unix)]
        permissions(&f, mode)?;
        #[cfg(windows)]
        ensure!(o.mode.is_none(), "POSIX permissions unsupported");
        ownership(&f)?;
        f.sync_all()?;
        drop(f);
        parent.rename(&tmp, &parent, &leaf)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = parent.unlink(&tmp, false);
    }
    result?;
    Ok(json!({"path":name,"sha256":digest(&bytes),"size_bytes":bytes.len()}))
}
pub fn run(job: &Job, root: &Path, dir: &Path) -> Result<Value> {
    let c = &job.call;
    let o = c.file_options.clone().unwrap_or_default();
    let name = c.path.as_deref().context("path")?;
    let started = now();
    let file = match c.kind.as_str() {
        "files.write" => write(root, c, &o)?,
        "files.read" => {
            let mut f = crate::fs::open(root, name, false)?;
            let total = f.metadata()?.len();
            let version = file_version(&f.metadata()?);
            let offset = o.offset.unwrap_or(0);
            ensure!(offset <= total, "read offset exceeds file size");
            f.seek(SeekFrom::Start(offset))?;
            let mut bytes = vec![];
            let limit = o.limit.unwrap_or(1024 * 1024);
            (&mut f).take(limit).read_to_end(&mut bytes)?;
            if o.limit.is_none() {
                ensure!(total <= 1024 * 1024, "use ranged reads for large files");
            }
            ensure!(
                version == file_version(&f.metadata()?),
                "FileChanged: file changed during read / 读取期间文件已变化"
            );
            json!({"path":name,"base64":STANDARD.encode(&bytes),"version":version,"sha256":if offset==0&&bytes.len() as u64==total{Some(digest(&bytes))}else{None},"chunk_sha256":digest(&bytes),"offset":offset,"size_bytes":total,"next_offset":offset+bytes.len() as u64,"has_more":(offset+bytes.len() as u64)<total})
        }
        "files.list" | "files.search" => listing(root, name, &o, c.kind == "files.search")?,
        "files.stat" => {
            if name == "." {
                let d = Dir::walk(root, name)?;
                json!({"path":".","type":"directory","size_bytes":d.file.metadata()?.len()})
            } else {
                let (parent, leaf) = Dir::parent(root, name)?;
                entry(&parent, &leaf, name)?
            }
        }
        _ => mutate(root, &c.kind, name, &o)?,
    };
    let result = json!({"state":"succeeded","id":job.id,"exit_code":null,"remote_exit_confirmed":true,"started_at":started,"finished_at":now(),"stdout":"","stderr":"","file":file});
    crate::fs::save(&dir.join("file-receipt"), &result)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn patterns() {
        assert!(glob("*.py", "你好.py"));
        assert!(glob("s?c/*", "src/a/b"));
        assert!(!glob("*.rs", "a.rs.tmp"));
    }
    #[test]
    fn atomic_and_confined() -> Result<()> {
        let root = std::env::temp_dir().join(format!("asb-files-{}", asb_protocol::new_id()));
        fs::create_dir(&root)?;
        let test = (|| -> Result<()> {
            let c: asb_protocol::Call = serde_json::from_value(
                json!({"type":"files.write","path":"a.bin","file_options":{"data_base64":"AAEC/w=="}}),
            )?;
            write(&root, &c, c.file_options.as_ref().unwrap())?;
            assert_eq!(fs::read(root.join("a.bin"))?, vec![0, 1, 2, 255]);
            let mut conflict = c.clone();
            conflict.expected_version = Some("wrong".into());
            assert!(write(&root, &conflict, conflict.file_options.as_ref().unwrap()).is_err());
            assert_eq!(fs::read(root.join("a.bin"))?, vec![0, 1, 2, 255]);
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(std::env::temp_dir(), root.join("escape"))?;
                assert!(Dir::walk(&root, "escape").is_err());
            }
            let list = listing(&root, ".", &FileOptions::default(), false)?;
            assert!(
                list["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|e| e["path"] == "a.bin")
            );
            mutate(
                &root,
                "files.rename",
                "a.bin",
                &FileOptions {
                    destination: Some("b.bin".into()),
                    ..Default::default()
                },
            )?;
            assert!(!root.join("a.bin").exists());
            assert!(root.join("b.bin").exists());
            Ok(())
        })();
        fs::remove_dir_all(root)?;
        test
    }
}
