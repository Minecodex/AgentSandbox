import type { Request } from "./model.ts";
import type { ExampleOptions } from "./sdk-examples.ts";
import { quote as quoted } from "./sdk-literals.ts";

export function checkpointSteps(q: Request, options: ExampleOptions) {
  if (!options.durable) return undefined;
  const str = (v: string) => quoted(v, q.language);
  const uuid = {
    Python: "str(uuid.uuid4())",
    "Node.js": "crypto.randomUUID()",
    Go: "uuid.NewString()",
    Rust: "&Uuid::new_v4().to_string()",
  }[q.language];
  const p = str(q.project),
    sid = str(q.session.trim()),
    seed = options.idempotencyKey ? str(options.idempotencyKey) : uuid;
  const newBox = options.lifetime === "workspace" && !q.instance;
  const openSeed = options.workspaceKey ? str(options.workspaceKey) : uuid;
  const known = q.instance && options.lifetime === "workspace" ? str(q.instance) : undefined;
  if (q.language === "Python")
    return {
      step: "step_key",
      open: newBox ? "workspace_key" : undefined,
      before: [
        `step_key = await journal.get_or_insert(${p}, workflow_run_id, step_slot, ${seed})`,
        ...(newBox
          ? [
              `workspace_key = await journal.get_or_insert(${p}, workflow_run_id, workspace_slot + "/open", ${openSeed})`,
            ]
          : []),
        ...(known
          ? [`await journal.put(${p}, workflow_run_id, workspace_slot + "/sandbox_id", ${known})`]
          : []),
      ],
      afterOpen: newBox
        ? [`await journal.put(${p}, workflow_run_id, workspace_slot + "/sandbox_id", box.id)`]
        : [],
      restart: [
        "",
        "# In a restarted worker, use the same Server URL and an active credential for the project.",
        "async def recover_step(client, journal, workflow_run_id, step_slot):",
        `    saved_key = await journal.get(${p}, workflow_run_id, step_slot)`,
        "    if saved_key is not None:",
        "        return await client.receipts.by_key(saved_key)",
        `    return await client.sessions.timeline(${sid})`,
      ],
    };
  if (q.language === "Node.js")
    return {
      step: "stepKey",
      open: newBox ? "workspaceKey" : undefined,
      before: [
        `const stepKey = await journal.getOrInsert(${p}, workflowRunId, stepSlot, ${seed});`,
        ...(newBox
          ? [
              `const workspaceKey = await journal.getOrInsert(${p}, workflowRunId, workspaceSlot + "/open", ${openSeed});`,
            ]
          : []),
        ...(known
          ? [`await journal.put(${p}, workflowRunId, workspaceSlot + "/sandbox_id", ${known});`]
          : []),
      ],
      afterOpen: newBox
        ? [`await journal.put(${p}, workflowRunId, workspaceSlot + "/sandbox_id", box.id);`]
        : [],
      restart: [
        "",
        "// In a restarted worker, use the same Server URL and an active credential for the project.",
        "async function recoverStep(client, journal, workflowRunId, stepSlot) {",
        `  const savedKey = await journal.get(${p}, workflowRunId, stepSlot);`,
        "  if (savedKey != null) return client.receipts.byKey(savedKey);",
        `  return client.sessions.timeline(${sid});`,
        "}",
      ],
    };
  if (q.language === "Go")
    return {
      step: "stepKey",
      open: newBox ? "workspaceKey" : undefined,
      before: [
        `stepKey, err := journal.GetOrInsert(ctx, ${p}, workflowRunID, stepSlot, ${seed})`,
        "if err != nil { return err }",
        ...(newBox
          ? [
              `workspaceKey, err := journal.GetOrInsert(ctx, ${p}, workflowRunID, workspaceSlot + "/open", ${openSeed})`,
              "if err != nil { return err }",
            ]
          : []),
        ...(known
          ? [
              `if err := journal.Put(ctx, ${p}, workflowRunID, workspaceSlot + "/sandbox_id", ${known}); err != nil { return err }`,
            ]
          : []),
      ],
      afterOpen: newBox
        ? [
            `if err := journal.Put(ctx, ${p}, workflowRunID, workspaceSlot + "/sandbox_id", box.ID); err != nil { return err }`,
          ]
        : [],
      restart: [
        "",
        "// In a restarted worker, use the same Server URL and an active credential for the project.",
        "func recoverStep(ctx context.Context, client *sandbox.Client, journal WorkflowJournal, workflowRunID, stepSlot string) error {",
        `    savedKey, found, err := journal.Get(ctx, ${p}, workflowRunID, stepSlot)`,
        "    if err != nil { return err }",
        "    if found {",
        "        receipt, err := client.Receipts.ByKey(ctx, savedKey)",
        "        if err != nil { return err }",
        "        fmt.Println(receipt)",
        "        return nil",
        "    }",
        `    items, err := client.Sessions.Timeline(ctx, ${sid})`,
        "    if err != nil { return err }",
        "    fmt.Println(items)",
        "    return nil",
        "}",
      ],
    };
  return {
    step: "&step_key",
    open: newBox ? "&workspace_key" : undefined,
    before: [
      `let step_key = journal.get_or_insert(${p}, workflow_run_id, step_slot, ${seed}).await?;`,
      ...(newBox
        ? [
            `let workspace_key = journal.get_or_insert(${p}, workflow_run_id, &format!("{workspace_slot}/open"), ${openSeed}).await?;`,
          ]
        : []),
      ...(known
        ? [
            `journal.put(${p}, workflow_run_id, &format!("{workspace_slot}/sandbox_id"), ${known}).await?;`,
          ]
        : []),
    ],
    afterOpen: newBox
      ? [
          `journal.put(${p}, workflow_run_id, &format!("{workspace_slot}/sandbox_id"), workspace.id()).await?;`,
        ]
      : [],
    restart: [
      "",
      "// In a restarted worker, use the same Server URL and an active credential for the project.",
      "async fn recover_step(client: &Client, journal: &WorkflowJournal, workflow_run_id: &str, step_slot: &str) -> Result<(), Box<dyn std::error::Error>> {",
      `    if let Some(saved_key) = journal.get(${p}, workflow_run_id, step_slot).await? {`,
      "        let receipt = client.receipts().by_key(&saved_key).await?;",
      '        println!("{receipt:?}");',
      "    } else {",
      `        let items = client.sessions().timeline(${sid}).await?;`,
      '        println!("{items:?}");',
      "    }",
      "    Ok(())",
      "}",
    ],
  };
}
