import { useState } from "react";
import { Panel, useWords } from "../ui";
import type { Language } from "../model";
import { colored } from "../code-highlight";
const samples: Record<Language, string> = {
  Python: `volume = await client.create_volume("repo", "docker", 2)
await client.wait_volume(volume.id)
box = await session.create_container(
    workspace_volume={"id": volume.id},
    initialization={"commands": [{"type": "exec", "argv": ["sh", "-c", "mkdir -p src"]}]})
terminal = await box.open_terminal()
await terminal.connect()
await terminal.write("npm test\\n")
async for event in terminal.events():
    if event.type == "output": print(event.data.decode(), end="")
# disconnect() only detaches observation; close() stops the terminal.
endpoint = await box.open_channel(port=3000)
websocket = await box.connect_service(3000, "/ws")
# Configure a pinned template first, then claim a fresh initialized instance.
warm = await client.configure_prewarm(name="coding", template_id=template_id, manager_id="docker")
# Poll client.list_prewarm() until ready > 0 before claiming.\nbox = await session.acquire_warm(warm.id, idempotency_key=step_id)`,
  "Node.js": `const volume = await client.createVolume("repo", "docker", 2);
// Poll getVolume(volume.id) until state === "ready".
const box = await session.createContainer({
  workspaceVolume: {id: volume.id},
  initialization: {commands: [{type: "exec", argv: ["sh", "-c", "mkdir -p src"]}]}
});
const terminal = await box.openTerminal();
await terminal.connect();
terminal.write("npm test\\n");
for await (const event of terminal.events()) console.log(event);
const endpoint = await box.openChannel({port: 3000});
const socket = await box.connectService(3000, "/ws");
const warm = await client.configurePrewarm({name: "coding", templateId, managerId: "docker"});
// Poll client.listPrewarm() until ready > 0 before claiming.\nconst fresh = await session.acquireWarm(warm.id, {idempotencyKey: stepId});`,
  Go: `volume, err := client.CreateVolume(ctx, "repo", "docker", 2, "create-repo")
// Poll GetVolume(ctx, id) until state == "ready"; check every error.
box, err := session.CreateContainer(ctx, sandbox.Options{
  WorkspaceVolume: &sandbox.WorkspaceVolume{ID: volume["id"].(string)},
  Initialization: &sandbox.Initialization{Commands: []sandbox.InitializationCommand{
    {Type: "exec", Argv: []string{"sh", "-c", "mkdir -p src"}},
  }},
})
terminal, err := box.OpenTerminal(ctx, nil)
channel, err := terminal.Connect(ctx, 0, false)
err = channel.Write(ctx, []byte("npm test\\n"))
frame, err := channel.Next(ctx)
endpoint, err := box.OpenChannel(ctx, 3000)
fresh, err := session.AcquireWarm(ctx, configID, "coding", nil, stepID)`,
  Rust: `let volume = client.create_volume("repo", "docker", 2.0, "create-repo").await?;
// Poll get_volume() until ready before mounting.
let box_ = session.create_container(Options::default()
    .workspace_volume(volume["id"].as_str().unwrap(), false)
    .initialization(vec![vec!["mkdir".into(), "-p".into(), "src".into()]], Duration::from_secs(60))
).await?;
let terminal = box_.open_terminal(None, RunCommandOpts::default()).await?;
let mut channel = terminal.connect(0, false).await?;
channel.write(b"npm test\\n").await?;
while let Some(frame) = channel.next().await? { println!("{frame}"); }
let endpoint = box_.open_channel(3000).await?;
let fresh = session.acquire_warm(config_id, "coding", HashMap::new(), step_id).await?;`,
};
export function HarnessExamples() {
  const t = useWords(),
    [lang, setLang] = useState<Language>("Python");
  return (
    <Panel className="sb-codepanel">
      <div className="sb-cardhead">
        <h2>{t("Harness 运行时接入", "Harness runtime integration")}</h2>
      </div>
      <div
        className="sb-code-tabs"
        role="group"
        aria-label="Harness SDK language"
      >
        {Object.keys(samples).map((v) => (
          <button
            key={v}
            aria-pressed={lang === v}
            onClick={() => setLang(v as Language)}
          >
            {v}
          </button>
        ))}
      </div>
      <p className="sb-help live-pad">
        {t(
          "在用户自己的 harness 中调用。终端和预览按管理器能力启用，预热为空时明确报错；取消本地观察不会重跑远程操作。",
          "Call these APIs from your own harness. Terminal and preview depend on manager capabilities. An empty prewarm target reports an error; cancelling observation never replays remote work.",
        )}
      </p>
      <pre className="live-code">
        <code>{colored(samples[lang])}</code>
      </pre>
    </Panel>
  );
}
