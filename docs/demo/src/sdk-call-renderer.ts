import type { Request } from "./model.ts";
import { clientConstructor } from "./sdk-connection.ts";
import { commandOptions, metadataPatchCode } from "./sdk-call-options.ts";
import { codeLines as lines, labelsLiteral, quote } from "./sdk-literals.ts";

export interface ExecutionExample {
  workspace: boolean;
  endpoint: string;
  open: string;
  environment: string;
  argv: string;
  before?: string[];
  after?: string[];
  recovery?: string[];
  key?: string;
  trace?: string;
  clientWaitMs?: number;
  metadataPatch?: Record<string,string|null>;
  commentMetadataPatch?: boolean;
  lifecycleExample?: boolean;
  asyncExample?: boolean;
  workingDirectory?: string;
  health?: { argv: string; windowMs: number };
}
const indent=(text:string)=>text.split("\n").map(line=>"    "+line).join("\n");
const background=(q:Request)=>q.background===true||q.task==="serve";
function sessionInit(q:Request){
  const l=q.language,id=quote(q.session.trim(),l),labels=q.sessionLabels===undefined?"":labelsLiteral(q.sessionLabels,l);
  if(l==="Python")return `session = client.session(${id}${labels?", labels="+labels:""})`;
  if(l==="Node.js")return `const session = client.session(${id}${labels?", { labels: "+labels+" }":""});`;
  if(l==="Go")return `session := client.Session(${id}${labels?", sandbox.WithSessionLabels("+labels+")":""})`;
  return `let session = client.session(${id})${labels?".with_labels("+labels+")":""};`;
}
function invocation(q:Request,a:ExecutionExample,opts:string){
  const l=q.language,box=l==="Rust"?"workspace":"box",str=(s:string)=>quote(s,l);
  const args=l==="Python"?(opts?", opts="+opts:""):l==="Node.js"?(opts?", "+opts:""):l==="Go"?(opts?", "+opts:""):", "+(opts||"Default::default()");
  if(!a.workspace){
    if(l==="Python")return `session.run_once([${a.argv}]${a.environment?", environment="+a.environment:""}${args})`;
    if(l==="Node.js"){
      const values=[a.environment&&"environment: "+a.environment,opts&&"opts: "+opts].filter(Boolean);
      return `session.runOnce([${a.argv}]${values.length?", { "+values.join(", ")+" }":""})`;
    }
    if(l==="Go"){
      const values=[a.environment&&"Environment: "+a.environment,opts&&"Command: "+opts].filter(Boolean);
      return `session.RunOnce(ctx, []string{${a.argv}}${values.length?", sandbox.RunOnceOpts{"+values.join(", ")+"}":""})`;
    }
    const config="RunOnceOpts::default()"+(a.environment?`.environment(${a.environment})`:"")+(opts?`.command(${opts})`:"");
    return `session.run_once(&[${a.argv}], ${config}).await?`;
  }
  if(q.task==="write"){
    if(l==="Python")return `box.files.write_text("notes.md", ${str(q.note??"")}${args})`;
    if(l==="Node.js")return `box.files.writeText("notes.md", ${str(q.note??"")}${args})`;
    if(l==="Go")return `box.Files.WriteText(ctx, "notes.md", ${str(q.note??"")}${args})`;
    return `${box}.files().write_text("notes.md", ${str(q.note??"")}${args}).await?`;
  }
  if(q.task==="shell"){
    const cmd=str(q.shellCommand??"pwd");
    if(l==="Python")return `box.commands.run_in_session(shell_id, ${cmd}${args})`;
    if(l==="Node.js")return `box.commands.runInSession(shellId, ${cmd}${args})`;
    if(l==="Go")return `box.Commands.RunInSession(ctx, shellID, ${cmd}${args})`;
    return `${box}.commands().run_in_session(&shell_id, ${cmd}${args}).await?`;
  }
  if(l==="Python")return `box.commands.run([${a.argv}]${args})`;
  if(l==="Node.js")return `box.commands.run([${a.argv}]${args})`;
  if(l==="Go")return `box.Commands.Run(ctx, []string{${a.argv}}${args})`;
  return `${box}.commands().run(&[${a.argv}]${args}).await?`;
}
function shellOpen(q:Request){
  if(q.task!=="shell")return "";
  const l=q.language,id=q.shellSessionId?quote(q.shellSessionId,l):"";
  if(l==="Python")return id?`shell_id = ${id}`:'shell_id = await box.commands.create_session(working_directory="/workspace")';
  if(l==="Node.js")return id?`const shellId = ${id};`:'const shellId = await box.commands.createSession({ workingDirectory: "/workspace" });';
  if(l==="Go")return id?`shellID := ${id}`:lines('shellID, err := box.Commands.CreateSession(ctx, "/workspace")','if err != nil { return err }');
  return id?`let shell_id = ${id}.to_string();`:'let shell_id = workspace.commands().create_session(Some("/workspace")).await?;';
}
function ownedShellCleanup(q:Request){
  if(q.task!=="shell"||q.shellSessionId)return "";
  if(q.language==="Python")return 'await box.commands.delete_session(shell_id)';
  if(q.language==="Node.js")return 'await box.commands.deleteSession(shellId);';
  if(q.language==="Go")return 'if err := box.Commands.DeleteSession(ctx, shellID); err != nil { return err }';
  return 'workspace.commands().delete_session(&shell_id).await?;';
}
function backgroundRecovery(q:Request,a:ExecutionExample){
  if(!background(q))return "";
  const l=q.language;
  let code:string;
  if(l==="Python")code=lines(
    'sandbox_id, command_id = box.id, execution.id',
    'if command_id is None: raise RuntimeError("Command ID unavailable; do not resubmit")',
    'print(sandbox_id, command_id)  # Save the original identity after startup.',
    'original = await session.connect(sandbox_id)',
    'status = await original.commands.get_command_status(command_id)',
    'cursor = 0  # Load the saved UTF-8 byte cursor when reconnecting.',
    'chunk = await original.commands.get_background_command_logs(command_id, cursor=cursor)',
    'print(chunk.content, end="")', 'cursor = chunk.cursor',
    '# await original.commands.interrupt(command_id)  # Explicit stop only.',
  );
  else if(l==="Node.js")code=lines(
    'const sandboxId = box.id, commandId = execution.id;',
    'if (!commandId) throw new Error("Command ID unavailable; do not resubmit");',
    'console.log({ sandboxId, commandId }); // Save after startup.',
    'const original = await session.connect(sandboxId);',
    'const status = await original.commands.getCommandStatus(commandId);',
    'let cursor = 0; // Restore the saved UTF-8 byte offset.',
    'const chunk = await original.commands.getBackgroundCommandLogs(commandId, { cursor });',
    'process.stdout.write(chunk.content);', 'cursor = chunk.cursor;',
    '// await original.commands.interrupt(commandId); // Explicit stop only.',
  );
  else if(l==="Go")code=lines(
    'sandboxID, commandID := box.ID, execution.ID',
    'if commandID == "" { return errors.New("command ID unavailable; do not resubmit") }',
    'log.Print(sandboxID, commandID)',
    'original, err := session.Connect(ctx, sandboxID)', 'if err != nil { return err }',
    'status, err := original.Commands.GetCommandStatus(ctx, commandID)', 'if err != nil { return err }', 'log.Print(status.Running, status.ExitCode)',
    'cursor := 0 // Restore the saved UTF-8 byte offset.',
    'chunk, err := original.Commands.GetBackgroundCommandLogs(ctx, commandID, cursor)', 'if err != nil { return err }',
    'log.Print(chunk.Content)', 'cursor = chunk.Cursor',
    '// if err := original.Commands.Interrupt(ctx, commandID); err != nil { return err }',
  );
  else code=lines(
    'let sandbox_id = &workspace.id;',
    'let command_id = execution.id.as_deref().ok_or("Command ID unavailable; do not resubmit")?;',
    'println!("{sandbox_id} {command_id}");',
    'let original = session.connect(sandbox_id).await?;',
    'let status = original.commands().get_command_status(command_id).await?;',
    'let mut cursor = 0; // Restore the saved UTF-8 byte offset.',
    'let chunk = original.commands().get_background_command_logs(command_id, cursor).await?;',
    'print!("{}", chunk.content);', 'cursor = chunk.cursor;',
    '// original.commands().interrupt(command_id).await?; // Explicit stop only.',
  );
  if(!a.health)return code;
  const p=l==="Python"?"# ":"// ";
  const healthOpts=l==="Python"?'RunCommandOpts(timeout=timedelta(seconds=5))':l==="Node.js"?'{ timeoutMs: 5000 }':l==="Go"?'sandbox.RunCommandOpts{Timeout: sandbox.Duration(5 * time.Second)}':'RunCommandOpts::default().timeout(Duration::from_secs(5))';
  const health=l==="Python"?`probe_result = await original.commands.run([${a.health.argv}], opts=${healthOpts})`:l==="Node.js"?`const probeResult = await original.commands.run([${a.health.argv}], ${healthOpts});`:l==="Go"?`probeResult, err := original.Commands.Run(ctx, []string{${a.health.argv}}, ${healthOpts})`:`let probe_result = original.commands().run(&[${a.health.argv}], ${healthOpts}).await?;`;
  return lines(code,p+`Optional HTTP check: 5000 ms per-probe runtime; application health window ${a.health.windowMs} ms.`,p+health,p+(l==="Python"?'healthy = probe_result.exit_code == 0':l==="Node.js"?'const healthy = probeResult.exitCode === 0;':l==="Go"?'// Check err and probeResult.ExitCode for actual health.':'let healthy = probe_result.exit_code == Some(0);'));
}
function outputs(q:Request){
  if(!q.outputs?.length)return "";
  const l=q.language,owner=q.task==="write"?'receipt':'execution';
  const body=l==="Python"?lines(`output_result = await ${owner}.outputs.wait()`,'downloaded = {}','for item in output_result.files:','    print(item.path, item.status, item.reason)','    if item.status == "ready":',`        downloaded[item.path] = await ${owner}.outputs.download(item.path)`,'        print(downloaded[item.path].download_status)'):
    l==="Node.js"?lines(`const outputResult = await ${owner}.outputs.wait();`,'const downloaded = new Map();','for (const item of outputResult.files) {','  console.log(item.path, item.status, item.reason);',`  if (item.status === "ready") downloaded.set(item.path, await ${owner}.outputs.download(item.path));`,'}'):
    l==="Go"?lines(`outputResult, err := ${owner}.Outputs.Wait(ctx)`,'if err != nil { return err }','for _, item := range outputResult.Files {','    log.Print(item.Path, item.Status, item.Reason)','    if item.Status == "ready" {',`        file, err := ${owner}.Outputs.Download(ctx, item.Path)`,'        if err != nil { return err }','        log.Print(file.DownloadStatus, len(file.Bytes))','    }','}'):
    lines(`let output_result = ${owner}.outputs.wait().await?;`,'for item in &output_result.files {','    println!("{} {} {:?}", item.path, item.status, item.reason);',`    if item.status == "ready" { let file = ${owner}.outputs.download(&item.path).await?; println!("{:?}", file.download_status); }`,'}');
  if(!background(q))return body;
  if(l==="Python")return lines('if not status.running:',indent(body));
  if(l==="Node.js")return lines('if (status.running === false) {',indent(body),'}');
  if(l==="Go")return lines('if !status.Running {',indent(body),'}');
  return lines('if !status.running {',indent(body),'}');
}
function lifecycle(q:Request,a:ExecutionExample){
  if(!a.workspace||!a.lifecycleExample)return "";
  const p=q.language==="Python"?"# ":"// ",box=q.language==="Rust"?"workspace":"box";
  const l=q.language;
  const close=l==="Python"?`await ${box}.close()`:l==="Node.js"?`await ${box}.close();`:l==="Go"?`if err := ${box}.Close(); err != nil { return err }`:`${box}.close().await?;`;
  const release=l==="Python"?`release = await ${box}.kill()`:l==="Node.js"?`const release = await ${box}.kill();`:l==="Go"?`release, err := ${box}.Kill(ctx) // Check err before using the receipt.`:`let release = ${box}.kill().await?;`;
  const destroy=l==="Python"?`release = await ${box}.destroy()`:l==="Node.js"?`const release = await ${box}.destroy();`:l==="Go"?`release, err := ${box}.Destroy(ctx)`:`let release = ${box}.destroy().await?;`;
  const wait=l==="Python"?'confirmed = await release.wait()':l==="Node.js"?'const confirmed = await release.wait();':l==="Go"?'confirmed, err := release.Wait(ctx)':'let confirmed = release.wait().await?;';
  return lines(p+'Optional lifecycle actions; choose one explicitly. Reusable handles are retained by default.',
    p+close,p+'close: local client resources only.',p+release,p+'kill: box-wide drain, cancel queued calls, stop original managed commands; receipt may be pending.',
    p+wait,p+'wait: SDK-local bounded observation (default 30 seconds); pending cleanup retains capacity.',
    p+destroy,p+'destroy: request kill and always close local resources, including on request failure; attached hosts are preserved.');

}
export function renderExecutionSample(q:Request,a:ExecutionExample){
  const l=q.language,str=(s:string)=>quote(s,l),opts=commandOptions(q,{key:a.key,trace:a.trace,clientWaitMs:a.clientWaitMs,workingDirectory:a.workingDirectory});
  const call=invocation(q,a,opts),variable=q.task==="write"?'receipt':'execution';
  const resultUse=background(q)?"":q.task==="write"?
    (l==="Python"?'print(receipt.operation_id)':l==="Node.js"?'console.log(receipt.operationId);':l==="Go"?'log.Print(receipt.OperationID)':'println!("{}", receipt.operation_id);'):
    (l==="Python"?'print(execution.exit_code)':l==="Node.js"?'console.log(execution.exitCode);':l==="Go"?'log.Print(execution.ExitCode)':'println!("{:?}", execution.exit_code);');
  const completion=lines(resultUse,ownedShellCleanup(q),backgroundRecovery(q,a),outputs(q));
  let body:string;
  if(l==="Python"){
    const invoke=`${variable} = await ${call}`;
    body=a.clientWaitMs===undefined?lines(invoke,completion):lines('try:',indent(invoke),'except ClientWaitTimeout as error:','    print(error.sandbox_id, error.id, error.operation_id)  # Only IDs actually received.','    # Observation ended. Do not resubmit, interrupt or destroy the environment.',completion&&'else:',completion&&indent(completion));
  }else if(l==="Node.js"){
    const invoke=`const ${variable} = await ${call};`;
    body=a.clientWaitMs===undefined?lines(invoke,completion):lines('try {',indent(lines(invoke,completion)),'} catch (error) {','    if (!(error instanceof ClientWaitTimeout)) throw error;','    console.log(error.sandboxId, error.id, error.operationId);','    // Observation ended. Do not resubmit, interrupt or destroy the environment.','}');
  }else if(l==="Go")body=lines(`${variable}, err := ${call}`,'if err != nil { return err }'+(a.clientWaitMs===undefined?'':' // ClientWaitTimeout carries only known IDs; no remote stop.'),completion);
  else body=lines(`let ${variable} = ${call};`,completion);
  const importDuration=opts.includes('timedelta')||Boolean(a.health);
  const patch=a.workspace&&a.metadataPatch?metadataPatchCode(q,a.metadataPatch):"";
  const p=l==="Python"?"# ":"// ";
  const patchCode=patch&&a.commentMetadataPatch?lines(p+'Optional metadata patch for the current open workspace.',p+patch):patch;
  const advanced=a.workspace&&a.asyncExample?lines(p+'Advanced asynchronous submission; ordinary run() already returns Execution.',p+(l==="Python"?'handle = await box.commands.submit([...], opts=RunCommandOpts())':l==="Go"?'handle, err := box.Commands.Submit(ctx, args, sandbox.RunCommandOpts{})':l==="Node.js"?'const handle = await box.commands.submit(args, {});':'let handle = workspace.commands().submit(&args, RunCommandOpts::default()).await?;'),p+(l==="Python"?'execution = await handle.wait()':l==="Go"?'execution, err := handle.Wait(ctx)':l==="Node.js"?'const execution = await handle.wait();':'let execution = handle.wait().await?;')):"";
  return lines(l==="Python"&&importDuration?'from datetime import timedelta':undefined,clientConstructor(l,'client',str(q.project),str(a.endpoint)),sessionInit(q),...(a.before??[]),a.workspace&&a.open,...(a.after??[]),a.workspace&&shellOpen(q),body,patchCode,...(a.recovery??[]),lifecycle(q,a),advanced);
}
