use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
#[derive(Deserialize, Clone)]
pub struct Config {
    pub id: String,
    pub kind: String,
    pub control_url: String,
    pub ca_file: PathBuf,
    pub cert_file: PathBuf,
    pub key_file: PathBuf,
    pub state_dir: PathBuf,
    pub guest_binary: PathBuf,
    pub capacity: Value,
    pub capacity_key: String,
    #[serde(default)]
    pub options: Value,
}
impl Config {
    pub fn read(path: &Path) -> Result<Self> {
        let c: Self = serde_json::from_slice(&fs::read(path)?)?;
        ensure!(
            asb_protocol::safe_id(&c.id) && asb_protocol::safe_id(&c.capacity_key),
            "invalid manager identity"
        );
        ensure!(
            url::Url::parse(&c.control_url)?.scheme() == "https",
            "control plane requires mTLS"
        );
        ensure!(
            matches!(
                c.kind.as_str(),
                "docker" | "kubernetes" | "local" | "ssh" | "firecracker" | "windows"
            ),
            "unsupported manager"
        );
        ensure!(
            c.state_dir.is_absolute() && c.guest_binary.is_absolute(),
            "absolute paths required"
        );
        fs::create_dir_all(&c.state_dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&c.state_dir, fs::Permissions::from_mode(0o700))?;
        }
        Ok(c)
    }
    pub fn client(&self) -> Result<reqwest::Client> {
        let pem = [
            fs::read(&self.cert_file)?,
            b"\n".to_vec(),
            fs::read(&self.key_file)?,
        ]
        .concat();
        Ok(reqwest::Client::builder()
            .identity(reqwest::Identity::from_pem(&pem)?)
            .add_root_certificate(reqwest::Certificate::from_pem(&fs::read(&self.ca_file)?)?)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(65))
            .build()?)
    }
    pub fn dir(&self, id: &str) -> Result<PathBuf> {
        ensure!(asb_protocol::safe_id(id), "invalid sandbox ID");
        Ok(self.state_dir.join(id))
    }
    pub fn opt(&self, k: &str) -> Result<&str> {
        self.options[k]
            .as_str()
            .with_context(|| format!("missing administrator setting {k}"))
    }
    pub fn report(&self, verified: &[String], metrics: Value) -> Value {
        let managed = self.kind != "ssh" || self.options["resident"] == true;
        let linux = (self.kind != "local" || cfg!(target_os = "linux"))
            && self.kind != "windows"
            && !(self.kind == "ssh" && self.options["guest_os"] == "windows");
        json!({"runtimes":verified,"capacity":self.capacity,"capacity_key":self.capacity_key,"node_id":self.id,
       "capabilities":{"workspace_diff":managed,"egress_destination":false,"egress_sample":linux&&managed,"background":managed,"interrupt":managed,"files":managed,"file_operations":managed,"file_permissions":managed&&linux,"http_service":managed,"http_websocket":managed,"native_stream":managed,"pty":managed&&linux,"code_context":false,"snapshot_memory":false,"shell":managed&&linux,"persistent_volumes":matches!(self.kind.as_str(),"docker"|"kubernetes"),"initialization":managed,
          "network_deny":self.kind=="docker"||self.kind=="firecracker"||self.kind=="kubernetes"&&self.options["deny_verified"]==true,
          "pause":self.kind=="docker"||self.kind=="windows"||self.kind=="firecracker","snapshot":matches!(self.kind.as_str(),"docker"|"kubernetes"|"firecracker")},
       "limits":{"file_write_bytes":16777216,"file_read_chunk_bytes":1048576,"workspace_snapshot_bytes":16777216,"workspace_snapshot_entries":2048,"http_request_bytes":4194304,"http_response_bytes":8388608,"http_timeout_ms":30000},
       "nodes":[{"id":self.id,"capacity":self.capacity,"scope":"runner_host","metrics":metrics,"sampled_at":asb_protocol::now()}]})
    }
}
pub fn read(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
pub fn save(path: &Path, value: &Value) -> Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(&serde_json::to_vec(value)?)?;
        f.sync_all()?;
    }
    fs::rename(tmp, path)?;
    Ok(())
}
pub async fn command(program: &str, args: &[String], stdin: Option<Vec<u8>>) -> Result<Vec<u8>> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(input) = stdin {
        let mut pipe = child.stdin.take().context("stdin")?;
        tokio::spawn(async move {
            let _ = pipe.write_all(&input).await;
        });
    }
    let output = tokio::time::timeout(Duration::from_secs(45), child.wait_with_output()).await??;
    ensure!(
        output.status.success(),
        "{} failed ({})",
        program,
        String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(500)
            .collect::<String>()
    );
    Ok(output.stdout)
}
pub fn args(xs: &[&str]) -> Vec<String> {
    xs.iter().map(|x| x.to_string()).collect()
}
#[cfg(target_os = "linux")]
pub fn metrics() -> Value {
    use std::sync::Mutex;
    static LAST: Mutex<Option<(u64, u64)>> = Mutex::new(None);
    let stat = fs::read_to_string("/proc/stat").unwrap_or_default();
    let nums: Vec<u64> = stat
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|s| s.parse().ok())
        .collect();
    let total = nums.iter().sum::<u64>();
    let idle = nums.get(3).copied().unwrap_or(0) + nums.get(4).copied().unwrap_or(0);
    let prev = LAST.lock().unwrap().replace((total, idle));
    let cpu = prev.and_then(|(t, i)| {
        let d = total.saturating_sub(t);
        (d > 0).then(|| 100. * (1. - (idle.saturating_sub(i)) as f64 / d as f64))
    });
    let mem = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let val = |k: &str| {
        mem.lines()
            .find(|l| l.starts_with(k))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|v| v.parse::<u64>().ok())
            .map(|v| v * 1024)
    };
    let m = val("MemTotal:");
    let disk=fs::read_to_string("/proc/self/mountinfo").ok().and_then(|_|{
      let mut stat=std::mem::MaybeUninit::<libc::statvfs>::uninit();if unsafe{libc::statvfs(c"/".as_ptr(),stat.as_mut_ptr())}!=0{return None;}let s=unsafe{stat.assume_init()};Some(json!({"total_bytes":s.f_blocks*s.f_frsize,"used_bytes":(s.f_blocks-s.f_bfree)*s.f_frsize}))});
    json!({"cpu_percent":cpu,"memory_total_bytes":m,"memory_used_bytes":m.zip(val("MemAvailable:")).map(|(t,a)|t.saturating_sub(a)),"disk":disk})
}
#[cfg(not(target_os = "linux"))]
pub fn metrics() -> Value {
    json!({"cpu_percent":null,"memory_used_bytes":null,"disk":null})
}
