#[cfg(unix)]
use crate::config::{read, save};
use crate::{
    config::{Config, args, command},
    hosts,
};
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::Dispatch;
use serde_json::{Value, json};
use std::{fs, path::Path};
#[cfg(unix)]
use std::{
    path::PathBuf,
    process::{Command, Stdio},
};
fn template<'a>(c: &'a Config, d: &Dispatch) -> Result<&'a Value> {
    let key = d.spec["artifact"]["ref"].as_str().context("template ref")?;
    c.options["templates"]
        .get(key)
        .context("unknown administrator-imported image")
}
fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
fn path<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    let raw = v[k].as_str().context("missing image location")?;
    ensure!(Path::new(raw).is_absolute(), "absolute image path required");
    Ok(raw)
}
pub fn domain_xml(d: &Dispatch, disk: &str, network: &str) -> String {
    let cpu = d.spec["resources"]["cpu"].as_f64().unwrap_or(1.).ceil() as u32;
    let ram = (d.spec["resources"]["memory_gib"].as_f64().unwrap_or(1.) * 1024.) as u64;
    format!(
        "<domain type='kvm'><name>asb-{id}</name><uuid>{id}</uuid><memory unit='MiB'>{ram}</memory><vcpu>{cpu}</vcpu><os><type arch='x86_64' machine='q35'>hvm</type></os><features><acpi/><apic/></features><devices><disk type='file' device='disk'><driver name='qemu' type='qcow2'/><source file='{disk}'/><target dev='sda' bus='sata'/></disk><interface type='network'><source network='{net}'/><model type='virtio'/></interface></devices></domain>",
        id = xml(&d.sandbox),
        disk = xml(disk),
        net = xml(network)
    )
}
async fn virsh(c: &Config, parts: &[&str]) -> Result<String> {
    let mut a = args(&[
        "--connect",
        c.options["uri"].as_str().unwrap_or("qemu:///system"),
    ]);
    a.extend(args(parts));
    Ok(
        String::from_utf8(
            command(c.options["virsh"].as_str().unwrap_or("virsh"), &a, None).await?,
        )?
        .trim()
        .into(),
    )
}
async fn listed(c: &Config, id: &str) -> Result<bool> {
    Ok(virsh(c, &["list", "--all", "--uuid"])
        .await?
        .lines()
        .any(|v| v.trim() == id))
}
pub async fn allocation(c: &Config, d: &Dispatch) -> Result<Option<String>> {
    if c.options["provider"] == "hyperv" {
        return Ok(hyperv(c, d, "inspect").await?["native"]
            .as_str()
            .map(str::to_owned));
    }
    if !listed(c, &d.sandbox).await? {
        return Ok(None);
    }
    ensure!(
        virsh(c, &["domname", &d.sandbox]).await? == format!("asb-{}", d.sandbox),
        "foreign domain"
    );
    Ok(Some(d.sandbox.clone()))
}
async fn hyperv(c: &Config, d: &Dispatch, action: &str) -> Result<Value> {
    let source = path(template(c, d)?, "vhdx")?;
    let dir = c.dir(&d.sandbox)?;
    fs::create_dir_all(&dir)?;
    let script = c.state_dir.join("asb-hyperv.ps1");
    if !script.exists() {
        fs::write(&script, include_str!("hyperv.ps1"))?;
    }
    let v = json!({"action":action,"name":format!("asb-{}",d.sandbox),"owner":format!("agentsandbox/{}/{}",d.project,d.sandbox),"id":d.native,"parent":source,"disk":dir.join("guest.vhdx"),"switch":c.opt("switch")?,"size":d.spec["resources"]});
    let a = args(&[
        "-NoLogo",
        "-NonInteractive",
        "-NoProfile",
        "-File",
        script.to_str().context("script path")?,
    ]);
    let out = command(
        c.options["powershell"].as_str().unwrap_or("powershell.exe"),
        &a,
        Some(serde_json::to_vec(&v)?),
    )
    .await?;
    Ok(serde_json::from_slice(&out)?)
}
pub(crate) async fn windows_host(c: &Config, d: &Dispatch) -> Result<Value> {
    let mut host = template(c, d)?["guest_ssh"].clone();
    let addr = if c.options["provider"] == "hyperv" {
        hyperv(c, d, "address").await?["address"]
            .as_str()
            .context("guest IP pending")?
            .to_string()
    } else {
        let raw = virsh(c, &["domifaddr", &d.sandbox, "--source", "lease"]).await?;
        raw.split_whitespace()
            .filter_map(|v| v.split_once('/').map(|(ip, _)| ip))
            .find(|v| v.parse::<std::net::Ipv4Addr>().is_ok())
            .context("guest IP pending")?
            .to_string()
    };
    host["hostname"] = json!(addr);
    Ok(host)
}
pub async fn windows(c: &Config, d: &Dispatch, action: &str) -> Result<Value> {
    let dir = c.dir(&d.sandbox)?;
    fs::create_dir_all(&dir)?;
    if c.options["provider"] == "hyperv" {
        let out = hyperv(c, d, action).await?;
        if action == "create" {
            let host = windows_host(c, d).await?;
            hosts::managed_ssh(c, d, &host, &json!({"action":"version"})).await?;
        }
        return Ok(out);
    }
    ensure!(
        c.options["provider"] == "qemu",
        "unknown Windows hypervisor"
    );
    let id = &d.sandbox;
    let active = listed(c, id).await?;
    if let Some(expected) = &d.native {
        ensure!(expected == id, "domain identity mismatch");
    }
    match action {
        "create" => {
            let t = template(c, d)?;
            let overlay = dir.join("guest.qcow2");
            if !active {
                if !overlay.exists() {
                    command(
                        c.options["qemu_img"].as_str().unwrap_or("qemu-img"),
                        &args(&[
                            "create",
                            "-f",
                            "qcow2",
                            "-F",
                            "qcow2",
                            "-b",
                            path(t, "qcow2")?,
                            overlay.to_str().context("disk path")?,
                        ]),
                        None,
                    )
                    .await?;
                }
                let xmlfile = dir.join("domain.xml");
                fs::write(
                    &xmlfile,
                    domain_xml(d, overlay.to_str().unwrap(), c.opt("network")?),
                )?;
                virsh(c, &["define", xmlfile.to_str().unwrap()]).await?;
            }
            ensure!(
                virsh(c, &["domname", id]).await? == format!("asb-{id}"),
                "foreign domain"
            );
            if virsh(c, &["domstate", id]).await? == "shut off" {
                virsh(c, &["start", id]).await?;
            }
            hosts::managed_ssh(
                c,
                d,
                &windows_host(c, d).await?,
                &json!({"action":"version"}),
            )
            .await?;
            Ok(json!({"state":"ready","native":id,"node":c.id}))
        }
        "release" => {
            if active {
                ensure!(
                    virsh(c, &["domname", id]).await? == format!("asb-{id}"),
                    "foreign domain"
                );
                if virsh(c, &["domstate", id]).await? != "shut off" {
                    virsh(c, &["destroy", id]).await?;
                }
                virsh(c, &["undefine", id]).await?;
            }
            ensure!(!listed(c, id).await?, "domain deletion pending");
            let disk = dir.join("guest.qcow2");
            if disk.exists() {
                fs::remove_file(disk)?;
            }
            Ok(json!({"state":"deleted","native":id}))
        }
        "pause" | "resume" => {
            let state = virsh(c, &["domstate", id]).await?;
            if (action == "pause" && state != "paused") || (action == "resume" && state == "paused")
            {
                virsh(
                    c,
                    &[
                        if action == "pause" {
                            "suspend"
                        } else {
                            "resume"
                        },
                        id,
                    ],
                )
                .await?;
            }
            Ok(json!({"state":if action=="pause"{"paused"}else{"running"},"native":id}))
        }
        _ => bail!("invalid VM lifecycle"),
    }
}
pub async fn windows_rpc(c: &Config, d: &Dispatch, v: &Value) -> Result<Value> {
    hosts::managed_ssh(c, d, &windows_host(c, d).await?, v).await
}
#[cfg(unix)]
pub async fn fc_stream(
    c: &Config,
    d: &Dispatch,
    q: &asb_protocol::channels::BridgeRequest,
) -> Result<asb_transport::Io> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let socket = tokio::net::UnixStream::connect(jail(c, d)?.join("run/vsock")).await?;
    let mut stream = BufReader::new(socket);
    stream.get_mut().write_all(b"CONNECT 6000\n").await?;
    let mut ack = String::new();
    stream.read_line(&mut ack).await?;
    ensure!(ack.starts_with("OK "), "original vsock unavailable");
    let mut request = serde_json::to_vec(&json!({"action":"bridge","target":q}))?;
    request.push(b'\n');
    stream.get_mut().write_all(&request).await?;
    Ok(Box::new(stream))
}
#[cfg(not(unix))]
pub async fn fc_stream(
    _: &Config,
    _: &Dispatch,
    _: &asb_protocol::channels::BridgeRequest,
) -> Result<asb_transport::Io> {
    bail!("Linux KVM stream required")
}
#[cfg(unix)]
fn jail(c: &Config, d: &Dispatch) -> Result<PathBuf> {
    Ok(Path::new(c.opt("jail_root")?)
        .join("firecracker")
        .join(&d.sandbox)
        .join("root"))
}
#[cfg(unix)]
async fn fc_api(root: &Path, m: reqwest::Method, route: &str, body: Value) -> Result<Value> {
    let client = reqwest::Client::builder()
        .unix_socket(root.join("run/firecracker.socket"))
        .build()?;
    let mut req = client.request(m, format!("http://localhost{route}"));
    if !body.is_null() {
        req = req.json(&body);
    }
    let r = req.send().await?.error_for_status()?.bytes().await?;
    if r.is_empty() {
        Ok(Value::Null)
    } else {
        Ok(serde_json::from_slice(&r)?)
    }
}
#[cfg(unix)]
pub async fn fc_rpc(c: &Config, d: &Dispatch, v: &Value) -> Result<Value> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let socket = tokio::net::UnixStream::connect(jail(c, d)?.join("run/vsock")).await?;
    let mut stream = BufReader::new(socket);
    stream.get_mut().write_all(b"CONNECT 6000\n").await?;
    let mut ack = String::new();
    stream.read_line(&mut ack).await?;
    ensure!(ack.starts_with("OK "), "guest vsock not ready");
    let mut b = serde_json::to_vec(v)?;
    b.push(b'\n');
    stream.get_mut().write_all(&b).await?;
    let mut result = String::new();
    stream.read_line(&mut result).await?;
    Ok(serde_json::from_str(&result)?)
}
#[cfg(not(unix))]
pub async fn fc_rpc(_: &Config, _: &Dispatch, _: &Value) -> Result<Value> {
    bail!("Linux KVM runner required")
}
#[cfg(unix)]
pub async fn firecracker(c: &Config, d: &Dispatch, action: &str) -> Result<Value> {
    use std::os::unix::fs::chown;
    let root = jail(c, d)?;
    let evidence = c.dir(&d.sandbox)?.join("vmm.json");
    let id = &d.sandbox;
    match action {
        "create" => {
            if !evidence.exists() {
                let t = template(c, d)?;
                let uid = c.options["jail_uid"].as_u64().context("jailer uid")? as u32;
                let gid = c.options["jail_gid"].as_u64().context("jailer gid")? as u32;
                ensure!(uid != 0 && gid != 0, "dedicated jail identity required");
                fs::create_dir_all(root.join("run"))?;
                fs::copy(path(t, "kernel")?, root.join("kernel"))?;
                fs::copy(path(t, "rootfs")?, root.join("rootfs"))?;
                let mut cfg = json!({"boot-source":{"kernel_image_path":"/kernel","boot_args":t["boot_args"].as_str().unwrap_or("console=ttyS0 reboot=k panic=1 pci=off root=/dev/vda rw")},"drives":[{"drive_id":"root","path_on_host":"/rootfs","is_root_device":true,"is_read_only":false}],"machine-config":{"vcpu_count":d.spec["resources"]["cpu"].as_f64().unwrap_or(1.).ceil() as u64,"mem_size_mib":(d.spec["resources"]["memory_gib"].as_f64().unwrap_or(1.)*1024.) as u64},"vsock":{"guest_cid":3,"uds_path":"/run/vsock"}});
                if d.spec["network"]["mode"] != "deny" {
                    if let Some(taps) = c.options["taps"].as_array() {
                        let busy: std::collections::BTreeSet<String> = fs::read_dir(&c.state_dir)?
                            .flatten()
                            .filter_map(|e| read(&e.path().join("vmm.json")).ok())
                            .filter_map(|v| v["tap"].as_str().map(str::to_owned))
                            .collect();
                        let tap = taps
                            .iter()
                            .filter_map(Value::as_str)
                            .find(|t| !busy.contains(*t))
                            .context("no free configured TAP")?;
                        cfg["network-interfaces"] =
                            json!([{"iface_id":"eth0","host_dev_name":tap}]);
                    }
                }
                fs::write(root.join("config.json"), serde_json::to_vec(&cfg)?)?;
                for name in ["kernel", "rootfs", "config.json", "run"] {
                    chown(root.join(name), Some(uid), Some(gid))?;
                }
                save(
                    &evidence,
                    &json!({"id":id,"launching":true,"tap":cfg["network-interfaces"][0]["host_dev_name"]}),
                )?;
                let mut child = Command::new(c.opt("jailer")?)
                    .args([
                        "--id",
                        id,
                        "--exec-file",
                        c.opt("firecracker")?,
                        "--uid",
                        &uid.to_string(),
                        "--gid",
                        &gid.to_string(),
                        "--chroot-base-dir",
                        c.opt("jail_root")?,
                        "--",
                        "--config-file",
                        "/config.json",
                        "--api-sock",
                        "/run/firecracker.socket",
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()?;
                let pid = child.id();
                let boot = fs::read_to_string(format!("/proc/{pid}/stat"))?
                    .rsplit_once(") ")
                    .context("VMM identity")?
                    .1
                    .split_whitespace()
                    .nth(19)
                    .context("VMM start")?
                    .to_owned();
                save(
                    &evidence,
                    &json!({"id":id,"pid":pid,"boot":boot,"tap":cfg["network-interfaces"][0]["host_dev_name"]}),
                )?;
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
            }
            fc_rpc(c, d, &json!({"action":"version"})).await?;
            Ok(json!({"state":"ready","native":id,"node":c.id}))
        }
        "pause" | "resume" => {
            fc_api(
                &root,
                reqwest::Method::PATCH,
                "/vm",
                json!({"state":if action=="pause"{"Paused"}else{"Resumed"}}),
            )
            .await?;
            Ok(json!({"state":if action=="pause"{"paused"}else{"running"},"native":id}))
        }
        "release" => {
            ensure!(
                d.native.as_ref() == Some(id),
                "original microVM identity required"
            );
            let ledger = read(&evidence)?;
            let pid = ledger["pid"].as_i64().context("unconfirmed VMM launch")?;
            ensure!(pid > 1, "invalid VMM pid");
            if let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) {
                ensure!(
                    stat.rsplit_once(") ")
                        .and_then(|s| s.1.split_whitespace().nth(19))
                        == ledger["boot"].as_str(),
                    "VMM identity changed"
                );
                unsafe {
                    libc::kill(pid as i32, libc::SIGKILL);
                }
                bail!("waiting for original VMM exit");
            }
            if root.exists() {
                fs::remove_dir_all(&root)?;
            }
            save(
                &evidence,
                &json!({"id":id,"pid":pid,"boot":ledger["boot"],"released":true}),
            )?;
            Ok(json!({"state":"deleted","native":id}))
        }
        _ => bail!("invalid action"),
    }
}
#[cfg(not(unix))]
pub async fn firecracker(_: &Config, _: &Dispatch, _: &str) -> Result<Value> {
    bail!("Linux KVM runner required")
}
