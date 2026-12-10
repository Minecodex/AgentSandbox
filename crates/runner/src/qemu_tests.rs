#![cfg(all(test, target_os = "linux"))]
use super::*;
use std::os::unix::fs::PermissionsExt;
#[tokio::test]
async fn qemu_overlays_boot_handshake_and_release_are_scoped_to_original_domain() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let write = |name: &str, text: String| {
        let f = root.join(name);
        fs::write(&f, format!("#!/bin/sh\nset -eu\n{text}\n")).unwrap();
        fs::set_permissions(f, fs::Permissions::from_mode(0o755)).unwrap();
    };
    let id = "e97c99de-a66e-49c3-bedd-5750d449d34c";
    write(
        "virsh",
        format!(
            r#"shift 2
 case "$1" in
 list) if test -e '{root}/domain'; then echo '{id}'; fi ;;
 define) cp "$2" '{root}/domain' ;;
 domname) echo 'asb-{id}' ;;
 domstate) if test -e '{root}/running'; then echo running; else echo 'shut off'; fi ;;
 start) touch '{root}/running' ;;
 domifaddr) echo 'vnet0 52:54:00:ab:cd:01 ipv4 192.0.2.2/24' ;;
 destroy) rm -f '{root}/running' ;;
 undefine) rm '{root}/domain' ;;
 *) exit 3 ;;
 esac"#,
            root = root.display()
        ),
    );
    write("qemu-img", "for last do :; done; touch \"$last\"".into());
    write("ssh", "cat >/dev/null; echo '{\"version\":1}'".into());
    fs::write(root.join("base.qcow2"), b"immutable").unwrap();
    let c = Config {
        id: "kvm".into(),
        kind: "windows".into(),
        control_url: String::new(),
        ca_file: "/unused".into(),
        cert_file: "/unused".into(),
        key_file: "/unused".into(),
        state_dir: root.join("state"),
        guest_binary: "/unused".into(),
        capacity_key: "node".into(),
        capacity: json!({}),
        options: json!({"provider":"qemu","virsh":root.join("virsh"),"qemu_img":root.join("qemu-img"),"ssh":root.join("ssh"),"network":"private","templates":{"win":{"qcow2":root.join("base.qcow2"),"guest_ssh":{"guest_path":"C:/guest.exe","user":"fixture","key_file":"/key","known_hosts":"/trust"}}}}),
    };
    let mut d = probe(&c, "windows");
    d.sandbox = id.into();
    d.project = "owner".into();
    d.spec["artifact"] = json!({"kind":"image","ref":"win"});
    let boot = vms::windows(&c, &d, "create").await.unwrap();
    assert_eq!(boot["native"], id);
    assert_eq!(vms::allocation(&c, &d).await.unwrap().as_deref(), Some(id));
    assert!(c.dir(id).unwrap().join("guest.qcow2").is_file());
    d.native = Some("replacement".into());
    assert!(vms::windows(&c, &d, "release").await.is_err());
    assert!(root.join("domain").is_file());
    d.native = Some(id.into());
    write("ssh", driver_recovery_tests::shell_rpc(root));
    driver_recovery_tests::verify_recovery(&c, &d, root).await;
    assert_eq!(
        vms::windows(&c, &d, "release").await.unwrap()["state"],
        "deleted"
    );
    assert!(!root.join("domain").exists());
    assert_eq!(fs::read(root.join("base.qcow2")).unwrap(), b"immutable");
}
