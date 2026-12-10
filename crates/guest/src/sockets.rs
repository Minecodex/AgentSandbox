#[cfg(target_os = "linux")]
mod linux {
    use std::{
        collections::{BTreeMap, BTreeSet},
        fs,
        net::{IpAddr, Ipv4Addr, Ipv6Addr},
    };
    fn address(s: &str) -> Option<String> {
        let (ip, port) = s.split_once(':')?;
        let port = u16::from_str_radix(port, 16).ok()?;
        if port == 0 {
            return None;
        }
        let bytes: Vec<u8> = ip
            .as_bytes()
            .chunks(8)
            .flat_map(|chunk| {
                u32::from_str_radix(std::str::from_utf8(chunk).unwrap_or(""), 16)
                    .ok()
                    .map(u32::to_le_bytes)
                    .into_iter()
                    .flatten()
            })
            .collect();
        let addr = if bytes.len() == 4 {
            IpAddr::V4(Ipv4Addr::from(<[u8; 4]>::try_from(bytes).ok()?))
        } else {
            IpAddr::V6(Ipv6Addr::from(<[u8; 16]>::try_from(bytes).ok()?))
        };
        Some(std::net::SocketAddr::new(addr, port).to_string())
    }
    /// Only attribute sockets held by descendants of this supervisor. Short connections can fall between samples.
    struct FileIdentity {
        uid: libc::uid_t,
        gid: libc::gid_t,
    }
    impl FileIdentity {
        fn workload() -> Option<Self> {
            if unsafe { libc::geteuid() } != 0 {
                return None;
            }
            let uid = std::env::var("ASB_WORK_UID")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(65534);
            // procfs checks the reader's filesystem credentials. Use the supervised
            // account for this read instead of granting workloads tracing capabilities.
            let gid = unsafe { libc::setfsgid(uid) } as libc::gid_t;
            let old = unsafe { libc::setfsuid(uid) } as libc::uid_t;
            Some(Self { uid: old, gid })
        }
    }
    impl Drop for FileIdentity {
        fn drop(&mut self) {
            unsafe {
                libc::setfsuid(self.uid);
                libc::setfsgid(self.gid);
            }
        }
    }
    pub fn sample(pids: &[i32], out: &mut BTreeSet<String>) {
        if out.len() >= 256 {
            return;
        }
        let _identity = FileIdentity::workload();
        let mut owned = BTreeSet::new();
        for pid in pids {
            if let Ok(entries) = fs::read_dir(format!("/proc/{pid}/fd")) {
                for f in entries.flatten().take(512) {
                    if let Ok(link) = fs::read_link(f.path()) {
                        if let Some(inode) = link
                            .to_str()
                            .and_then(|v| v.strip_prefix("socket:["))
                            .and_then(|v| v.strip_suffix(']'))
                        {
                            owned.insert(inode.to_owned());
                        }
                    }
                }
            }
        }
        if owned.is_empty() {
            return;
        }
        let mut found = BTreeMap::new();
        for table in ["tcp", "tcp6", "udp", "udp6"] {
            if let Ok(src) = fs::read_to_string(format!("/proc/net/{table}")) {
                for line in src.lines().skip(1) {
                    let c: Vec<_> = line.split_whitespace().collect();
                    if c.len() > 9 && owned.contains(c[9]) {
                        if let Some(ip) = address(c[2]) {
                            found.insert(c[9].to_string(), ip);
                        }
                    }
                }
            }
        }
        for dest in found.into_values() {
            if out.len() < 256 {
                out.insert(dest);
            }
        }
    }
    #[test]
    fn ipv4_and_v6() {
        assert_eq!(address("0100007F:01BB").as_deref(), Some("127.0.0.1:443"));
        assert_eq!(
            address("00000000000000000000000001000000:0050").as_deref(),
            Some("[::1]:80")
        );
    }
}
#[cfg(target_os = "linux")]
pub use linux::sample;
