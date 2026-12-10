#![cfg(all(test, target_os = "linux"))]
use super::*;

pub(super) fn shell_rpc(root: &Path) -> String {
    format!(
        r#"v=$(cat)
case "$v" in
 *'"action":"version"'*) echo '{{"version":1}}' ;;
 *'"action":"start"'*) echo start >> '{root}/starts'; echo '{{"state":"running","id":"original-command","started_at":"2026-01-01T00:00:00Z"}}' ;;
 *'"action":"status"'*)
    if test -e '{root}/offline'; then exit 255; fi
    echo '{{"state":"succeeded","id":"original-command","exit_code":0,"remote_exit_confirmed":true,"started_at":"2026-01-01T00:00:00Z","finished_at":"2026-01-01T00:00:01Z","stdout":"original-result","outputs":[]}}' ;;
 *'"action":"logs"'*) echo '{{"data":""}}' ;;
 *) exit 4 ;;
esac"#,
        root = root.display()
    )
}

pub(super) fn socket_rpc(root: &Path, v: &Value) -> Option<Value> {
    match v["action"].as_str()? {
        "version" => Some(json!({"version":1})),
        "start" => {
            use std::io::Write;
            writeln!(
                fs::OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open(root.join("starts"))
                    .unwrap(),
                "start"
            )
            .unwrap();
            Some(
                json!({"state":"running","id":"original-command","started_at":"2026-01-01T00:00:00Z"}),
            )
        }
        "status" if root.join("offline").exists() => None,
        "status" => Some(
            json!({"state":"succeeded","id":"original-command","exit_code":0,"remote_exit_confirmed":true,"started_at":"2026-01-01T00:00:00Z","finished_at":"2026-01-01T00:00:01Z","stdout":"original-result","outputs":[]}),
        ),
        "logs" => Some(json!({"data":""})),
        _ => None,
    }
}

/// Keep the hardware transport mocked while exercising the native driver's durable command path.
pub(super) async fn verify_recovery(c: &Config, base: &Dispatch, root: &Path) {
    let runner = Runner {
        c: c.clone(),
        client: Client::new(),
        docker: None,
    };
    let dir = c.dir(&base.sandbox).unwrap();
    fs::create_dir_all(&dir).unwrap();
    save(&dir.join("binding"), &json!({"project":base.project,"manager":base.manager,"revision":base.revision,"receipt":{"native":base.native}})).unwrap();
    let mut d = base.clone();
    d.kind = "run".into();
    d.attempt = Some("original-attempt".into());
    d.operation = Some("original-operation".into());
    d.payload = json!({"request":{"session_id":"business-session","environment":{"mode":"connect","sandbox_id":d.sandbox},"call":{"type":"exec","argv":["echo","original-result"]}}});
    assert_eq!(runner.advance(&d).await.unwrap()["state"], "running");
    fs::write(root.join("offline"), b"transport disconnected").unwrap();
    let resumed = Runner {
        c: c.clone(),
        client: Client::new(),
        docker: None,
    };
    assert_eq!(resumed.advance(&d).await.unwrap()["state"], "unknown");
    fs::remove_file(root.join("offline")).unwrap();
    let done = resumed.advance(&d).await.unwrap();
    assert_eq!(done["stdout"], "original-result");
    assert_eq!(done["id"], "original-command");
    assert_eq!(resumed.advance(&d).await.unwrap(), done);
    assert_eq!(fs::read_to_string(root.join("starts")).unwrap(), "start\n");
}
