import { useId } from "react";
import { FileCode2, FolderGit2 } from "lucide-react";
import { Field, Pick, useWords, type T } from "./ui";
import type { Backend } from "./model";
import {
  exampleWorktree,
  gitExamples,
  inPlaceDirectories,
  validWorkspaceSource,
  worktrees,
  type FrozenWorkspaceSource,
  type WorkspaceFiles,
  type WorkspaceSource,
} from "./workspace-source";
import "./workspace-source.css";

function kindName(kind: WorkspaceSource["kind"] | undefined, t: T) {
  if (kind === "worktree") return t("工作树隔离副本", "Isolated working-tree copy");
  if (kind === "git") return t("固定 Git 提交", "Pinned Git commit");
  if (kind === "inPlace") return t("在原目标目录就地执行", "In-place target directory");
  return t("使用环境默认内容", "Use the environment's files");
}
export function WorkspaceSourceSummary({
  source,
  files,
}: {
  source?: FrozenWorkspaceSource;
  files?: WorkspaceFiles;
}) {
  const t = useWords();
  if (!source) return <small className="sb-help">{kindName(undefined, t)}</small>;
  const spec = source.spec,
    visible = files ?? source.files,
    paths = [...new Set([...Object.keys(visible), ...Object.keys(source.files)])].sort();
  return (
    <div className="ws-source-summary" data-testid="workspace-source-summary">
      <strong>
        <FolderGit2 size={15} />
        {kindName(spec.kind, t)}
      </strong>
      <code data-testid="workspace-source-location">
        {spec.kind === "git" ? spec.repository : spec.directory}
      </code>
      {spec.kind === "inPlace" && (
        <small>
          {t(
            "本页显示离线样例目标目录的文件状态。命令的采集证据见执行详情。",
            "Files shown here belong to the offline target fixture. The execution detail lists the evidence collected for each command.",
          )}
        </small>
      )}
      <div className="ws-baseline">
        <span>{t("冻结基线", "Frozen baseline")}</span>{" "}
        <code data-testid="workspace-baseline">{source.baselineId}</code>
      </div>
      {spec.kind === "worktree" && (
        <small>
          {t("导入时已有未提交修改", "Already modified at import")} ·{" "}
          {worktrees.find((w) => w.directory === spec.directory)?.modified.join(", ")}
          {spec.includeUntracked.length > 0 && (
            <>
              {" "}
              · {t("选入的新文件", "Included new files")} · {spec.includeUntracked.join(", ")}
            </>
          )}
        </small>
      )}
      <details>
        <summary>
          {files ? t("工作区文件", "Workspace files") : t("导入时的文件", "Files at opening")} ·{" "}
          {paths.length}
        </summary>
        {paths.map((path) => {
          const f = visible[path],
            original = source.files[path],
            diff = JSON.stringify(f) !== JSON.stringify(original);
          return (
            <details className="ws-file" key={path} data-file={path}>
              <summary>
                <FileCode2 size={13} />
                <code>{path}</code>
                {files && diff && (
                  <span>
                    {!f
                      ? t("已删除", "Deleted")
                      : original
                        ? t("已修改", "Modified")
                        : t("新增", "Added")}
                  </span>
                )}
              </summary>
              {f &&
                ("text" in f ? (
                  <pre>
                    {f.text.length > 650
                      ? f.text.slice(0, 650) + "…"
                      : f.text || t("（空文件）", "(empty file)")}
                  </pre>
                ) : (
                  <span>
                    {t("二进制文件", "Binary file")} ·{" "}
                    {Math.floor((f.base64.length * 3) / 4) -
                      (f.base64.endsWith("==") ? 2 : f.base64.endsWith("=") ? 1 : 0)}{" "}
                    B
                  </span>
                ))}
            </details>
          );
        })}
      </details>
    </div>
  );
}
export function WorkspaceSourceFields({
  backend,
  value,
  onChange,
  locked,
  existing = false,
}: {
  backend: Backend;
  value?: WorkspaceSource;
  onChange: (v: WorkspaceSource | undefined) => void;
  locked?: FrozenWorkspaceSource;
  existing?: boolean;
}) {
  const t = useWords(),
    list = useId();
  if (existing || locked)
    return (
      <div className="ws-source-fields">
        <small>{t("现有工作区的源码来源", "Source of the existing workspace")}</small>
        <WorkspaceSourceSummary source={locked} />
      </div>
    );
  function change(kind: string) {
    if (kind === "worktree") onChange(exampleWorktree());
    else if (kind === "git")
      onChange({ kind: "git", repository: gitExamples[0].repository, commit: gitExamples[0].commit });
    else if (kind === "inPlace") onChange({ kind: "inPlace", directory: inPlaceDirectories[0] });
    else onChange(undefined);
  }
  const attach = backend === "ssh" || backend === "local",
    tree =
      value?.kind === "worktree" ? worktrees.find((w) => w.directory === value.directory) : undefined;
  return (
    <fieldset className="ws-source-fields">
      <legend>{t("工作区源码", "Workspace source")}</legend>
      <Pick
        label={t("源码来源", "Source type")}
        test="workspace-source-mode"
        value={value?.kind ?? ""}
        change={change}
        options={[
          ["", kindName(undefined, t)],
          ["worktree", kindName("worktree", t)],
          ["git", kindName("git", t)],
          ...(attach || value?.kind === "inPlace"
            ? [["inPlace", kindName("inPlace", t)] as [string, string]]
            : []),
        ]}
      />
      {value?.kind === "worktree" && (
        <>
          <Field title={t("SDK 主机工作树目录", "Working-tree directory on the SDK host")}>
            <input
              data-testid="source-directory"
              list={list}
              value={value.directory}
              onChange={(e) => onChange({ ...value, directory: e.target.value, includeUntracked: [] })}
            />
          </Field>
          <datalist id={list}>
            {worktrees.map((w) => (
              <option key={w.directory} value={w.directory} />
            ))}
          </datalist>
          <small>
            {t(
              "离线样例含 Git 跟踪状态与未提交内容。只冻结本次选定的文件。",
              "This offline fixture includes Git tracking information and uncommitted edits. Only selected files are captured.",
            )}
          </small>
          {tree && (
            <>
              <div>
                {t("已跟踪", "Tracked")} · {tree.tracked.length}{" "}
                <small>
                  {t("含未提交修改", "Uncommitted edits")} · {tree.modified.join(", ")}
                </small>
              </div>
              <div className="ws-untracked">
                <b>{t("选入未跟踪文件", "Include untracked files")}</b>
                {tree.untracked.map((path) => (
                  <label key={path}>
                    <input
                      type="checkbox"
                      data-testid={"source-include-" + path}
                      checked={value.includeUntracked.includes(path)}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          includeUntracked: e.target.checked
                            ? [...value.includeUntracked, path]
                            : value.includeUntracked.filter((p) => p !== path),
                        })
                      }
                    />
                    <code>{path}</code>
                  </label>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {value?.kind === "git" && (
        <>
          <Field title={t("离线样例仓库", "Offline fixture repository")}>
            <input data-testid="source-repository" readOnly value={value.repository} />
          </Field>
          <Field title={t("完整 Git 提交 ID", "Full Git commit ID")}>
            <input
              data-testid="source-commit"
              list={list}
              value={value.commit}
              onChange={(e) => onChange({ ...value, commit: e.target.value })}
            />
          </Field>
          <datalist id={list}>
            {gitExamples.map((g) => (
              <option key={g.commit} value={g.commit}>
                {g.version}
              </option>
            ))}
          </datalist>
          <small>
            {t(
              "选择随 Demo 提供的提交对象和文件。此操作不联网。",
              "Select a bundled commit and its file contents. The demo runs offline.",
            )}
          </small>
        </>
      )}
      {value?.kind === "inPlace" && (
        <>
          <Field title={t("原目标上的现有目录", "Existing directory on the target")}>
            <input
              data-testid="source-directory"
              list={list}
              value={value.directory}
              onChange={(e) => onChange({ ...value, directory: e.target.value })}
            />
          </Field>
          <datalist id={list}>
            {inPlaceDirectories.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
          <small>
            {t(
              "写入保存在本项目原目标的模拟目录。再次接入同一目录时可读回。",
              "Writes persist in this project's simulated target directory and can be read when it is reattached.",
            )}
          </small>
        </>
      )}
      {value && !validWorkspaceSource(value, backend) && (
        <small role="status" className="ws-source-error">
          {t(
            "请使用该模式支持的离线示例目录或完整提交。",
            "Choose a supported offline directory or a bundled full commit ID.",
          )}
        </small>
      )}
    </fieldset>
  );
}
