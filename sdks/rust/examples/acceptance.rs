use agentsandbox::{
    Client, Label, Options, OutputSpec, RunCommandOpts, RunOnceOpts, WorkspaceSource,
};
use anyhow::{Context, Result, ensure};
#[tokio::main]
async fn main() -> Result<()> {
    let c = Client::builder()
        .base_url(std::env::var("ASB_TEST_URL")?)
        .project_id("acceptance")
        .token(std::env::var("ASB_TEST_TOKEN")?)
        .build()?;
    let s = c
        .session("rust-sdk")
        .with_labels(vec![Label::new("title", "Rust SDK")]);
    let options = RunOnceOpts::default()
        .environment(
            Options::default()
                .manager_id("test-docker")
                .image(std::env::var("ASB_TEST_IMAGE")?)
                .cpu(0.25)
                .memory_gib(0.125)
                .disk_gib(1),
        )
        .command(RunCommandOpts::default().outputs(vec![
            OutputSpec::new("missing.txt", true),
            OutputSpec::new("result.txt", true),
        ]));
    let run = s
        .run_once(
            &[
                "sh",
                "-c",
                "echo rust-output > result.txt; echo failed >&2; exit 7",
            ],
            options,
        )
        .await?;
    ensure!(
        run.exit_code == Some(7) && run.error.is_some() && !run.logs.stderr.is_empty(),
        "nonzero result"
    );
    let report = run.outputs.wait().await?;
    ensure!(
        report.state == "failed" && report.settled,
        "per-file output state"
    );
    ensure!(
        run.outputs.download("result.txt").await?.bytes.as_deref() == Some(b"rust-output\n"),
        "delivered bytes"
    );
    println!("Rust SDK verified real exit, stderr and delivered bytes");
    let b = s
        .create_container(
            Options::default()
                .manager_id("test-docker")
                .image(std::env::var("ASB_TEST_IMAGE")?)
                .cpu(0.25)
                .memory_gib(0.125)
                .disk_gib(1),
        )
        .await?;
    let test = async {
        let bound = c.session("rust-second").connect(&b.id).await?;
        bound
            .patch_metadata(std::collections::HashMap::from([(
                "team".into(),
                Some("rust".into()),
            )]))
            .await?;
        bound
            .files()
            .write_text("notes.md", "rust", Default::default())
            .await?;
        let opts = RunCommandOpts::default()
            .idempotency_key(b.id.clone())
            .traceparent("00-0123456789abcdef0123456789abcdef-76543210abcdef01-01");
        let one = bound
            .commands()
            .run(&["cat", "notes.md"], opts.clone())
            .await?;
        let two = bound
            .commands()
            .run(&["cat", "notes.md"], opts.clone())
            .await?;
        ensure!(one.operation_id == two.operation_id, "identity");
        ensure!(
            bound
                .commands()
                .run(&["echo", "changed"], opts)
                .await
                .is_err(),
            "payload conflict"
        );
        use agentsandbox::FilesystemOpts;
        bound
            .files()
            .mkdir(
                "native/deep",
                FilesystemOpts {
                    parents: true,
                    ..Default::default()
                },
            )
            .await?;
        bound
            .files()
            .write_files(
                &[
                    agentsandbox::WriteEntry {
                        path: "native/deep/a.txt".into(),
                        data: b"a".to_vec(),
                        mode: None,
                        parents: false,
                    },
                    agentsandbox::WriteEntry {
                        path: "native/deep/b.txt".into(),
                        data: vec![0, 255, 1],
                        mode: None,
                        parents: false,
                    },
                ],
                RunCommandOpts::default().idempotency_key(format!("{}-batch", b.id)),
            )
            .await?;
        ensure!(
            bound
                .files()
                .search("native", "*.txt", Default::default())
                .await?["entries"]
                .as_array()
                .unwrap()
                .len()
                == 2,
            "file search"
        );
        ensure!(
            bound.files().read_range("native/deep/b.txt", 1, 1).await?["base64"] == "/w==",
            "binary range"
        );
        bound
            .files()
            .rename("native/deep/a.txt", "native/deep/c.txt", Default::default())
            .await?;
        bound.files().chmod("native/deep/c.txt", 0o755).await?;
        ensure!(
            bound.files().stat("native/deep/c.txt").await?["mode"] == 0o755,
            "permissions"
        );
        let env = bound
            .commands()
            .run(
                &["sh", "-c", "printf \"$CUSTOM\""],
                RunCommandOpts::default().envs(std::collections::HashMap::from([(
                    "CUSTOM".into(),
                    "rust".into(),
                )])),
            )
            .await?;
        ensure!(env.logs.stdout[0].text == "rust", "command environment");
        bound.pause().await?.wait().await?;
        c.session("rust-paused-reconnect")
            .connect(&bound.id)
            .await?
            .resume()
            .await?
            .wait()
            .await?;
        let snapshot = bound.create_snapshot("rust-native").await?;
        snapshot.wait().await?;
        c.get_template(&snapshot.id).await?;
        c.delete_template(&snapshot.id).await?;
        bound.renew(std::time::Duration::from_secs(60)).await?;
        bound.get_metrics().await?;
        bound
            .files()
            .write_bytes(
                "native-server",
                &std::fs::read(std::env::var("ASB_HTTP_FIXTURE")?)?,
                FilesystemOpts {
                    mode: Some(0o755),
                    ..Default::default()
                },
            )
            .await?;
        let server = bound
            .commands()
            .run(
                &["./native-server", "8080"],
                RunCommandOpts::default().background(true),
            )
            .await?;
        let response = bound
            .request_service(
                8080,
                agentsandbox::ServiceOpts {
                    path: "/health".into(),
                    ..Default::default()
                },
            )
            .await?;
        ensure!(response.body == b"harness-ok", "HTTP service");
        bound.get_endpoint(8080).await?;
        let terminal = bound
            .open_terminal(
                Some(vec![
                    "sh".into(),
                    "-c".into(),
                    "test -t 0 && printf rust-pty; sleep 20".into(),
                ]),
                RunCommandOpts::default(),
            )
            .await?;
        let mut channel = terminal.connect(0, false).await?;
        let mut output = String::new();
        while !output.contains("rust-pty") {
            let frame = channel.next().await?.context("terminal closed")?;
            if let Some(data) = frame["data_base64"].as_str() {
                use base64::Engine;
                output.push_str(&String::from_utf8_lossy(
                    &base64::engine::general_purpose::STANDARD.decode(data)?,
                ));
            }
        }
        channel.disconnect().await?;
        terminal.close().await?;
        let sid = server.id.as_deref().unwrap();
        bound.commands().interrupt(sid).await?;
        for _ in 0..70 {
            if !bound.commands().get_command_status(sid).await?.running {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        bound
            .files()
            .remove(
                "native",
                FilesystemOpts {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
        let shell = bound.commands().create_session(Some("/workspace")).await?;
        bound
            .commands()
            .run_in_session(&shell, "export AGENT=rust", Default::default())
            .await?;
        let check = bound
            .commands()
            .run_in_session(&shell, "echo \"$AGENT\"", Default::default())
            .await?;
        ensure!(check.logs.stdout[0].text == "rust", "shell state");
        bound.commands().delete_session(&shell).await?;
        let bg = bound
            .commands()
            .run(&["sleep", "25"], RunCommandOpts::default().background(true))
            .await?;
        let id = bg
            .id
            .as_deref()
            .ok_or_else(|| anyhow::anyhow!("native ID missing"))?;
        ensure!(
            bound.commands().get_command_status(id).await?.running,
            "background status"
        );
        bound.commands().interrupt(id).await?;
        Ok::<_, anyhow::Error>(())
    }
    .await;
    let released = b.destroy().await?.wait().await?;
    ensure!(released["state"] == "confirmed");
    test?;
    let defaults = Client::builder()
        .base_url(std::env::var("ASB_TEST_URL")?)
        .project_id("sdk-defaults")
        .token(std::env::var("ASB_DEFAULTS_TOKEN")?)
        .build()?;
    let imported = defaults
        .session("rust-source")
        .create_container(
            Options::default()
                .cpu(0.125)
                .workspace_source(WorkspaceSource::git(
                    &std::env::var("ASB_SOURCE_PATH")?,
                    &std::env::var("ASB_SOURCE_COMMIT")?,
                )),
        )
        .await?;
    let result = imported
        .commands()
        .run(&["./run.sh"], Default::default())
        .await;
    imported.destroy().await?.wait().await?;
    ensure!(
        result?.logs.stdout[0].text == "SDK-SOURCE",
        "Git executable permissions"
    );
    println!("Rust inherited defaults and executable Git source verified");
    Ok(())
}
