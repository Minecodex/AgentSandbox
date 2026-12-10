use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
#[derive(Parser)]
#[command(
    name = "agentsandboxctl",
    version,
    about = "Install and inspect private AgentSandbox deployments"
)]
struct Cli {
    #[arg(long, global = true, default_value = "agentsandbox.yaml")]
    config: PathBuf,
    #[command(subcommand)]
    action: Action,
}
#[derive(Subcommand)]
enum Action {
    Init,
    Preflight,
    Plan,
    Install,
    Upgrade,
    Status,
    Verify,
    Uninstall,
    /// Print the administrator credential to the operator's terminal.
    AdminToken,
    /// Issue a runner certificate and register its public fingerprint.
    Enroll {
        #[arg(long)]
        id: String,
        #[arg(long)]
        kind: String,
        #[arg(long)]
        output: PathBuf,
        #[arg(long)]
        api_url: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Install {
    release: String,
    namespace: String,
    #[serde(default)]
    context: Option<String>,
    chart: PathBuf,
    #[serde(default)]
    values: Option<PathBuf>,
    #[serde(default = "timeout")]
    timeout: String,
}
fn timeout() -> String {
    "10m".into()
}
fn run(cmd: &str, params: &[String], stdin: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut c = Command::new(cmd)
        .args(params)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("cannot start {cmd}"))?;
    if let Some(v) = stdin {
        c.stdin.take().unwrap().write_all(v)?;
    }
    let out = c.wait_with_output()?;
    ensure!(
        out.status.success(),
        "{cmd} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(out.stdout)
}
fn v(xs: &[&str]) -> Vec<String> {
    xs.iter().map(|s| s.to_string()).collect()
}
impl Install {
    fn helm(&self, cmd: &str, extra: &[&str]) -> Result<Vec<u8>> {
        let mut a = v(&[cmd, &self.release]);
        if matches!(cmd, "template" | "upgrade" | "install") {
            a.push(self.chart.to_string_lossy().to_string());
            if let Some(f) = &self.values {
                a.extend(v(&["-f", f.to_str().context("values path")?]));
            }
        }
        a.extend(v(&["--namespace", &self.namespace]));
        if let Some(c) = &self.context {
            a.extend(v(&["--kube-context", c]));
        }
        a.extend(v(extra));
        run("helm", &a, None)
    }
    fn kube(&self, extra: &[&str]) -> Result<Vec<u8>> {
        let mut a = v(&["--namespace", &self.namespace]);
        if let Some(c) = &self.context {
            a.extend(v(&["--context", c]));
        }
        a.extend(v(extra));
        run("kubectl", &a, None)
    }
    fn preflight(&self) -> Result<()> {
        ensure!(self.chart.join("Chart.yaml").is_file(), "chart not found");
        run("helm", &v(&["version", "--short"]), None)?;
        self.kube(&["version", "-o", "json"])?;
        self.kube(&["auth", "can-i", "create", "deployments.apps", "--quiet"])?;
        self.helm("template", &[])?;
        println!("Kubernetes, namespace permissions and Helm rendering verified.");
        Ok(())
    }
    fn admin_token(&self) -> Result<Vec<u8>> {
        let spec: Value = serde_json::from_slice(&self.kube(&[
            "get",
            "deployment",
            &format!("{}-server", self.release),
            "-o",
            "json",
        ])?)?;
        let env = spec["spec"]["template"]["spec"]["containers"][0]["env"]
            .as_array()
            .context("server environment")?;
        let key = &env
            .iter()
            .find(|v| v["name"] == "ASB_ADMIN_TOKEN")
            .context("administrator credential")?["valueFrom"]["secretKeyRef"];
        self.named_secret(
            key["name"].as_str().context("Secret name")?,
            key["key"].as_str().context("Secret key")?,
        )
    }
    fn secret(&self, name: &str, field: &str) -> Result<Vec<u8>> {
        self.named_secret(&format!("{}-{name}", self.release), field)
    }
    fn named_secret(&self, name: &str, field: &str) -> Result<Vec<u8>> {
        use base64::Engine;
        let bytes = self.kube(&["get", "secret", name, "-o", "json"])?;
        let data: Value = serde_json::from_slice(&bytes)?;
        Ok(base64::engine::general_purpose::STANDARD.decode(
            data["data"][field]
                .as_str()
                .context("missing secret field")?,
        )?)
    }
}
fn print_redacted(render: &[u8]) -> Result<()> {
    for doc in serde_yaml::Deserializer::from_slice(render) {
        let mut v = Value::deserialize(doc)?;
        if v.is_null() {
            continue;
        }
        if v["kind"] == "Secret" {
            v.as_object_mut().unwrap().remove("data");
            v.as_object_mut().unwrap().remove("stringData");
        }
        println!("---\n{}", serde_yaml::to_string(&v)?);
    }
    Ok(())
}
fn bootstrap(c: &Install, id: &str, kind: &str, out: &Path, api_url: &str) -> Result<()> {
    ensure!(
        !id.is_empty()
            && id.len() < 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)),
        "invalid manager ID"
    );
    ensure!(
        [
            "local",
            "docker",
            "kubernetes",
            "ssh",
            "firecracker",
            "windows"
        ]
        .contains(&kind),
        "invalid manager kind"
    );
    ensure!(!out.exists(), "output directory must be new");
    fs::create_dir_all(out)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(out, fs::Permissions::from_mode(0o700))?;
    }
    let temp = tempfile::tempdir()?;
    let name = |p: &str| temp.path().join(p).to_string_lossy().to_string();
    fs::write(name("ca.key"), c.secret("issuer", "ca.key")?)?;
    let ca = c.secret("issuer", "ca.crt")?;
    fs::write(name("ca.crt"), &ca)?;
    fs::write(out.join("ca.crt"), ca)?;
    let key = out.join("runner.key");
    let crt = out.join("runner.crt");
    fs::write(
        name("ext"),
        b"basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=clientAuth\n",
    )?;
    run(
        "openssl",
        &v(&[
            "req",
            "-new",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-subj",
            &format!("/CN={id}"),
            "-keyout",
            key.to_str().unwrap(),
            "-out",
            &name("request"),
        ]),
        None,
    )?;
    run(
        "openssl",
        &v(&[
            "x509",
            "-req",
            "-in",
            &name("request"),
            "-CA",
            &name("ca.crt"),
            "-CAkey",
            &name("ca.key"),
            "-CAcreateserial",
            "-days",
            "90",
            "-extfile",
            &name("ext"),
            "-out",
            crt.to_str().unwrap(),
        ]),
        None,
    )?;
    let cert = run(
        "openssl",
        &v(&["x509", "-in", crt.to_str().unwrap(), "-outform", "DER"]),
        None,
    )?;
    use sha2::Digest;
    let fp = hex::encode(sha2::Sha256::digest(cert));
    let token = String::from_utf8(c.admin_token()?)?;
    let url = url::Url::parse(api_url)?;
    ensure!(
        url.scheme() == "https" || matches!(url.host_str(), Some("localhost" | "127.0.0.1")),
        "private HTTPS endpoint required"
    );
    let body = json!({"id":id,"name":id,"kind":kind,"fingerprint":fp});
    let mut http = reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none());
    if let Ok(file) = std::env::var("ASB_API_CA_FILE") {
        http = http.add_root_certificate(reqwest::Certificate::from_pem(&fs::read(file)?)?);
    }
    let http = http.build()?;
    http.post(format!("{}/admin/managers", api_url.trim_end_matches('/')))
        .bearer_auth(token.trim())
        .json(&body)
        .send()?
        .error_for_status()?;
    println!(
        "Registered {id}. Runner certificate, private key and CA are in {}.",
        out.display()
    );
    Ok(())
}
fn main() -> Result<()> {
    let cli = Cli::parse();
    if matches!(cli.action, Action::Init) {
        ensure!(!cli.config.exists(), "configuration exists");
        fs::write(
            cli.config,
            serde_yaml::to_string(&Install {
                release: "agentsandbox".into(),
                namespace: "agentsandbox".into(),
                context: None,
                chart: "deploy/helm/agentsandbox".into(),
                values: None,
                timeout: timeout(),
            })?,
        )?;
        return Ok(());
    }
    let mut c: Install = serde_yaml::from_slice(&fs::read(&cli.config)?)?;
    let base = cli.config.parent().unwrap_or(Path::new("."));
    c.chart = base.join(c.chart);
    c.values = c.values.map(|p| base.join(p));
    for n in [&c.release, &c.namespace] {
        ensure!(
            !n.is_empty()
                && n.len() < 54
                && n.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "invalid release/namespace"
        );
    }
    match cli.action {
        Action::Preflight => c.preflight()?,
        Action::Plan => print_redacted(&c.helm("template", &[])?)?,
        Action::Install | Action::Upgrade => {
            c.preflight()?;
            let args = if matches!(cli.action, Action::Install) {
                vec![
                    "--install",
                    "--create-namespace",
                    "--wait",
                    "--timeout",
                    &c.timeout,
                ]
            } else {
                vec!["--wait", "--timeout", &c.timeout]
            };
            print!("{}", String::from_utf8(c.helm("upgrade", &args)?)?);
        }
        Action::Status => {
            let v: Value = serde_json::from_slice(&c.helm("status", &["-o", "json"])?)?;
            println!(
                "{}",
                json!({"name":v["name"],"namespace":v["namespace"],"revision":v["version"],"info":{"status":v["info"]["status"]}})
            );
        }
        Action::Verify => {
            c.kube(&[
                "rollout",
                "status",
                &format!("deployment/{}-server", c.release),
                "--timeout",
                &c.timeout,
            ])?;
            c.kube(&[
                "rollout",
                "status",
                &format!("deployment/{}-worker", c.release),
                "--timeout",
                &c.timeout,
            ])?;
            let path = format!(
                "/api/v1/namespaces/{}/services/{}-api:http/proxy/dependenciesz",
                c.namespace, c.release
            );
            let bytes = c.kube(&["get", "--raw", &path])?;
            let health: Value = serde_json::from_slice(&bytes)?;
            ensure!(health["ready"] == true, "control plane not ready");
            println!("{}", health);
        }
        Action::Uninstall => print!(
            "{}",
            String::from_utf8(c.helm("uninstall", &["--wait", "--timeout", &c.timeout])?)?
        ),
        Action::AdminToken => println!("{}", String::from_utf8(c.admin_token()?)?),
        Action::Enroll {
            id,
            kind,
            output,
            api_url,
        } => bootstrap(&c, &id, &kind, &output, &api_url)?,
        Action::Init => bail!("invalid command"),
    }
    Ok(())
}
