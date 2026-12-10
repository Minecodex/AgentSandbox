#![cfg(all(test, target_os = "linux"))]
use super::*;
use std::os::unix::fs::PermissionsExt;
fn config(root: &Path, kind: &str) -> Config {
    Config {
        id: "fixture-manager".into(),
        kind: kind.into(),
        control_url: "https://not-dialled.invalid".into(),
        ca_file: "/unused".into(),
        cert_file: "/unused".into(),
        key_file: "/unused".into(),
        state_dir: root.join("node"),
        guest_binary: root.join("guest"),
        capacity_key: "node".into(),
        capacity: json!({"cpu":4,"memory_gib":8,"disk_gib":64}),
        options: json!({}),
    }
}
fn task(c: &Config, runtime: &str) -> Dispatch {
    let mut d = probe(c, runtime);
    d.sandbox = "0934db94-f2ef-4b20-bc6a-9272d87c1201".into();
    d.project = "test".into();
    d.revision = 4;
    d.spec["artifact"] = json!({"kind":"image","ref":"golden"});
    d
}
fn script(dir: &Path, name: &str, body: &str) {
    let path = dir.join(name);
    fs::write(&path, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}
fn proof_dir() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}
#[test]
fn cilium_policy_targets_only_the_original_pod_and_declared_dns_names() {
    let tmp = proof_dir();
    let c = config(tmp.path(), "kubernetes");
    let mut d = task(&c, "gvisor");
    d.spec["network"] = json!({"mode":"allowlist","hosts":["packages.example.org"]});
    let p = verification::cilium_policy(&d).unwrap();
    assert_eq!(
        p["spec"]["endpointSelector"]["matchLabels"]["agentsandbox-id"],
        d.sandbox
    );
    assert_eq!(
        p["spec"]["egress"][1]["toFQDNs"][0]["matchName"],
        "packages.example.org"
    );
    assert_eq!(
        p["spec"]["egress"][0]["toPorts"][0]["rules"]["dns"][0]["matchName"],
        "packages.example.org"
    );
}
#[tokio::test]
async fn isolated_runtime_manifests_and_uid_preconditions_reach_the_native_kubernetes_driver() {
    let tmp = proof_dir();
    let dir = tmp.path();
    let mut c = config(dir, "kubernetes");
    let fake = dir.join("kubectl");
    let log = dir.join("pod.json");
    let deletion = dir.join("deletion");
    let shell = format!(
        r#"case " $* " in
 *" get pod "*) if test -e '{log}' && ! test -f '{delete}'; then cat '{log}'; fi ;;
 *" create -f "*) read -r line || true; printf '%s' "$line" > '{spec}'; cat '{ready}' > '{log}'; cat '{log}' ;;
 *" exec -i "*) exec '{rpc}' ;;
 *" delete --raw "*) cat > '{delete}' ;;
 *) exit 2 ;;
esac"#,
        log = log.display(),
        delete = deletion.display(),
        spec = dir.join("spec").display(),
        ready = dir.join("ready").display(),
        rpc = dir.join("guest-rpc").display()
    );
    script(dir, "kubectl", &shell);
    script(dir, "guest-rpc", &driver_recovery_tests::shell_rpc(dir));
    c.options = json!({"kubectl":fake,"namespace":"authorized","guest_image":"owned/guest:v1","handlers":{"gvisor":"runsc","kata":"kata-qemu"}});
    for (rt, handler) in [("gvisor", "runsc"), ("kata", "kata-qemu")] {
        let mut d = task(&c, rt);
        d.spec["verified_node_ids"] = json!(["worker-a"]);
        let ready = json!({"metadata":{"uid":"original-uid","labels":{"agentsandbox-project":d.project,"agentsandbox-id":d.sandbox}},"status":{"phase":"Running"},"spec":{"nodeName":"worker-a"}});
        fs::write(dir.join("ready"), serde_json::to_vec(&ready).unwrap()).unwrap();
        let api = kubernetes::Kubernetes::new(&c);
        let (id, node) = api.create(&d).await.unwrap();
        assert_eq!((id.as_str(), node.as_str()), ("original-uid", "worker-a"));
        d.native = Some(id);
        let spec = read(&dir.join("spec")).unwrap();
        assert_eq!(spec["spec"]["runtimeClassName"], handler);
        assert_eq!(
            spec["spec"]["affinity"]["nodeAffinity"]["requiredDuringSchedulingIgnoredDuringExecution"]
                ["nodeSelectorTerms"][0]["matchFields"][0]["values"],
            json!(["worker-a"])
        );
        assert_eq!(spec["spec"]["automountServiceAccountToken"], false);
        driver_recovery_tests::verify_recovery(&c, &d, dir).await;
        fs::remove_file(dir.join("starts")).unwrap();
        fs::remove_file(c.dir(&d.sandbox).unwrap().join("terminal-original-attempt")).unwrap();
        fs::remove_file(c.dir(&d.sandbox).unwrap().join("issued-original-attempt")).unwrap();
        let mut replaced = ready.clone();
        replaced["metadata"]["uid"] = json!("replacement");
        save(&log, &replaced).unwrap();
        assert!(api.release(&d).await.is_err());
        assert!(!deletion.exists());
        save(&log, &ready).unwrap();
        assert_eq!(api.release(&d).await.unwrap()["state"], "deleted");
        assert_eq!(
            read(&deletion).unwrap()["preconditions"]["uid"],
            "original-uid"
        );
        fs::remove_file(&log).unwrap();
        fs::remove_file(&deletion).unwrap();
    }
}
#[test]
fn windows_domain_uses_imported_overlay_and_escaped_native_identifiers() {
    let tmp = proof_dir();
    let c = config(tmp.path(), "windows");
    let d = task(&c, "windows");
    let xml = vms::domain_xml(&d, "/images/a&b.qcow2", "isolated");
    assert!(xml.contains("a&amp;b.qcow2"));
    assert!(xml.contains(&format!("<uuid>{}</uuid>", d.sandbox)));
    assert!(xml.contains("type='kvm'"));
}
#[tokio::test]
async fn windows_hyperv_lifecycle_drives_a_host_process_and_requires_guest_handshake() {
    // Fake only the hardware tools. The Rust driver still selects the template, passes original
    // identities, asks the host for a live address, invokes the guest and checks teardown.
    let tmp = proof_dir();
    let dir = tmp.path();
    let mut c = config(dir, "windows");
    fs::create_dir_all(&c.state_dir).unwrap();
    c.options = json!({"provider":"hyperv","powershell":dir.join("powershell.exe"),"ssh":dir.join("ssh"),"switch":"work","templates":{"golden":{"vhdx":dir.join("base.vhdx"),"guest_ssh":{"guest_path":"C:/AgentSandbox/guest.exe","user":"runner","key_file":"/key","known_hosts":"/trust"}}}});
    script(
        dir,
        "powershell.exe",
        &format!(
            r#"v=$(cat); printf '%s\n' "$v" >> '{}'; case "$v" in *'"action":"create"'*) echo '{{"state":"ready","native":"vm-guid"}}';; *'"action":"address"'*) echo '{{"address":"192.0.2.10"}}';; *'"action":"release"'*) echo '{{"state":"deleted","native":"vm-guid"}}';; *) exit 4;; esac"#,
            dir.join("hyperv.log").display()
        ),
    );
    script(dir, "ssh", "cat >/dev/null; echo '{\"version\":1}'");
    let mut d = task(&c, "windows");
    assert_eq!(
        vms::windows(&c, &d, "create").await.unwrap()["state"],
        "ready"
    );
    d.native = Some("vm-guid".into());
    script(dir, "ssh", &driver_recovery_tests::shell_rpc(dir));
    driver_recovery_tests::verify_recovery(&c, &d, dir).await;
    assert_eq!(
        vms::windows(&c, &d, "release").await.unwrap()["state"],
        "deleted"
    );
    let log = fs::read_to_string(dir.join("hyperv.log")).unwrap();
    assert!(log.contains("base.vhdx") && log.contains("vm-guid") && log.contains(&d.sandbox));
}
#[tokio::test]
async fn firecracker_jailer_builds_the_real_configuration_and_fences_replaced_vmm() {
    let tmp = proof_dir();
    let dir = tmp.path();
    let mut c = config(dir, "firecracker");
    fs::create_dir_all(&c.state_dir).unwrap();
    fs::write(dir.join("linux"), b"kernel").unwrap();
    fs::write(dir.join("disk"), b"rootfs").unwrap();
    script(dir, "jailer", "exec sleep 25");
    c.options = json!({"jail_root":dir.join("jails"),"jailer":dir.join("jailer"),"firecracker":"/usr/bin/firecracker","jail_uid":65534,"jail_gid":65534,"templates":{"golden":{"rootfs":dir.join("disk"),"kernel":dir.join("linux")}}});
    let mut d = task(&c, "firecracker");
    d.spec["network"] = json!({"mode":"deny"});
    fs::create_dir_all(c.dir(&d.sandbox).unwrap()).unwrap();
    let jail = dir.join("jails/firecracker").join(&d.sandbox).join("root");
    let socket = jail.join("run/vsock");
    fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let sock = tokio::net::UnixListener::bind(socket).unwrap();
    let rpc_root = dir.to_path_buf();
    let guest = tokio::spawn(async move {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        loop {
            let (stream, _) = sock.accept().await.unwrap();
            let mut channel = tokio::io::BufReader::new(stream);
            let mut line = String::new();
            channel.read_line(&mut line).await.unwrap();
            assert_eq!(line, "CONNECT 6000\n");
            channel.get_mut().write_all(b"OK 6000\n").await.unwrap();
            line.clear();
            channel.read_line(&mut line).await.unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            if let Some(response) = driver_recovery_tests::socket_rpc(&rpc_root, &request) {
                let mut bytes = serde_json::to_vec(&response).unwrap();
                bytes.push(b'\n');
                channel.get_mut().write_all(&bytes).await.unwrap();
            }
        }
    });
    let result = vms::firecracker(&c, &d, "create").await.unwrap();
    d.native = Some(result["native"].as_str().unwrap().to_owned());
    driver_recovery_tests::verify_recovery(&c, &d, dir).await;
    guest.abort();
    let cfg = read(&jail.join("config.json")).unwrap();
    assert_eq!(cfg["drives"][0]["path_on_host"], "/rootfs");
    assert!(cfg.get("network-interfaces").is_none());
    assert_eq!(cfg["vsock"]["guest_cid"], 3);
    let file = c.dir(&d.sandbox).unwrap().join("vmm.json");
    let original = read(&file).unwrap();
    let mut wrong = original.clone();
    wrong["boot"] = json!("replacement");
    save(&file, &wrong).unwrap();
    assert!(
        vms::firecracker(&c, &d, "release")
            .await
            .unwrap_err()
            .to_string()
            .contains("identity changed")
    );
    save(&file, &original).unwrap();
    for _ in 0..20 {
        if vms::firecracker(&c, &d, "release").await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(!jail.exists());
}
