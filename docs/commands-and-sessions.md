# 命令查回、后台运行、Metadata 与 Shell 会话

[打开 SDK](demo/index.html#sdk?project=atlas-search) · [沙箱实例](demo/index.html#instances) · [协议草案](contracts/execution.openapi.json)

AgentSandbox SDK 提供自己的命令接口，[普通返回值、统一选项与一次性调用](sdk-surface.md)说明直接执行方式。创建或连接工作区后，通过 `box.commands.run` 执行；后台命令在启动得到确认时返回原命令 ID，之后查询状态、增量日志或明确请求中断。项目、Agent 业务会话、操作号和 Span 继续用于平台观测。真实控制台和四语言 SDK 使用私有 Server。离线页面保留故障演练。

[后台命令界面](demo/previews/command-background.png) · [按 ID 查回界面](demo/previews/command-recovery.png) · [Shell 输出与关联](demo/previews/persistent-shell.png)

## 中断连接后查回原命令

保存 `sandbox_id` 与执行器返回的 `command_id`。客户端停止等待或输出流断开后，重新连接原沙箱，通过 `get_command_status(command_id)` 查询。后台日志通过 `get_background_command_logs(command_id, cursor)` 继续读取；cursor 是 UTF-8 字节偏移，沿用响应返回的下一位置。离线模型按最多 4 KiB 的完整 UTF-8 片段分页，源日志容量与追踪预览上限分别处理。

查回不再次执行命令，不切换管理器，不延长环境 TTL 或会话留存。没有拿到命令 ID 时不能推定上一条请求就是目标，也不能自动重发有副作用的命令。平台操作与步骤键保留作观测和高级诊断，常规 SDK 恢复流程使用沙箱 ID 和命令 ID。

前台命令的实时流与后台累计日志分别处理；断开的前台流不承诺能通过后台日志接口重放。已经回收的环境也不能再连接原执行器；平台此前采集的追踪和交付文件仍在统一留存窗口内查询。纯 SSH 原通道断线继续采用已确认的五次查回规则，缺少原生命令查询能力时明确返回不支持。

## 后台运行与应用健康分别判断

`commands.run(..., opts=RunCommandOpts(background=True))` 返回启动确认及原命令 ID。它不等待进程结束，也不代表 HTTP 应用已经就绪。需要健康检查时，在同一工作区用普通命令或有界探测查询端口。应用未就绪本身不会自动中断后台命令。

运行状态包含命令 ID、原命令、是否运行、实际退出码、开始与结束时刻。无法取得原回执时返回明确原因，不能填入退出 0。显式 `interrupt(command_id)` 只作用于原进程树，确认停止后释放该次执行槽。每个活命令占一个项目执行槽，同一实例的资源只预留一次。已确认启动的后台命令不持有普通命令锁；前台调用继续有界顺序等待。

后台运行用于可复用工作区。HTTP 服务与有限时长的后台任务使用同一个命令接口。服务就绪和端口探测属于应用诊断。后台期间的文件净变化标明执行区间内重叠的命令，已声明输出在原进程实际结束时冻结，后续写入不能改变交付版本。

## 沙箱 Metadata

每个沙箱句柄保存 `metadata` 字符串映射，例如 `{"team":"search","environment":"dev"}`。创建时可指定，实例列表可按键值过滤，详情可查看和修改。Metadata 描述整个沙箱；会话 labels 和调用 labels 分别描述 Agent 会话与单次调用。

Patch 使用合并语义：提供字符串的键新增或覆盖，值为 `null` 的键删除，省略的键保持当前值，空对象不产生修改。系统命名空间 `agentsandbox.io/` 保留给平台。Metadata 中的 `project` 只是用户文本，不能改变实例真实项目归属、凭据或管理器。

SDK 接入页的「查看 Metadata 修改示例」默认关闭，仅在可复用工作区显示；开启后四种语言以注释展示可选的增改和删除写法，不给模拟调用添加额外修改。实例的当前 metadata 可更新。操作的执行上下文在 Runner 首次领取命令的同一事务冻结，因此排队期间的修改会进入本次快照；派发后的修改不改写历史，即使启动回执迟到或原任务重新领取，也继续使用第一次冻结的 Metadata。尚未派发时没有已冻结的快照。界面操作写入实例活动记录。Metadata 不是文件修改，不调用宿主命令，也不占执行并发槽。

## 持久 Shell 会话

Agent 业务会话可以包含多个沙箱和多个 Shell 会话。SDK 表单尚未绑定工作区时保持空选择，用户可以显式连接已有实例，或先以普通命令创建可复用工作区，再管理其 Shell 会话；入口不自动改选其他管理器的实例。`commands.create_session(working_directory=...)` 返回独立 Shell ID，`run_in_session(shell_id, command)` 在同一个 Bash 中连续执行，工作目录和显式设置的环境变量继续生效。例如先执行 `export DEMO=hello; cd /workspace`，下一条执行 `echo "$DEMO"; pwd`。普通 `commands.run` 不因共享业务会话而继承这个 Shell 状态。

每条 Shell 命令仍有独立操作和 Span，并关联原沙箱、原 Shell 与原管理器。Shell ID 不能跨实例或跨项目使用。客户端刷新后可继续使用仍存活的原会话；删除会话会终止它持有的 Shell，正在运行的命令先请求停止并核对原回执，之后清理环境状态。环境终止或到期使相应 Shell 失效，新建同名实例不会恢复旧进程。

删除请求先将 Shell 置为 `closing`。来宾刚收到请求时仍可能返回 `open`，控制面保留关闭意图并继续领取原关闭任务，只有取得 `closed` 回执才确认完成。迟到的打开回执不会将 `closing` 或 `closed` 的会话重新开放。SDK 的删除接口返回请求受理；需要确认的调用方查询原 Shell 状态。

本轮 Shell 模型面向支持驻留执行器的 Linux Bash。Windows 和只有 SSH 命令通道的目标明确显示能力限制。离线演示支持有限的 `export`、`unset`、`cd`、`pwd` 和 `echo` 夹具，未支持的形式整段拒绝、返回 127 并保留原会话状态，避免伪造 Bash 结果；浏览器不会执行真实用户命令。

## 观测与留存

SDK 的命令查回与中断按项目、实例、原生命令身份验证。平台保留业务会话和操作关联；命令成功或失败与证据补传、文件交付分别展示。当前实例配置与历史操作快照分别保存，整个业务会话的追踪、日志、源码、差异、标签、步骤键和已交付文件继续统一保留 7 天。活动执行先完成生命周期处理，查询和下载不续期。

参考 [OpenSandbox Python 命令与 Shell 会话](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/sdks/python.md)、[Execd 协议](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/execd-api.yaml)、[Metadata 合并协议](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/sandbox-lifecycle.yml)。本平台保留自己的项目授权、观测与统一留存规则，不声明与 OpenSandbox HTTP 协议逐字段兼容。

## 自研 Harness 的扩展工具

沙箱与单次命令支持 `envs`。普通命令合并默认变量和单次覆盖；Linux Bash 的初始变量与本次临时覆盖分开处理。文件 API 支持原生目录、搜索、二进制与范围读取、版本条件写入、重命名和删除；逐次调用仍进入操作与证据链。

`request_service` / `requestService` 将本沙箱的 loopback HTTP 请求作为有界操作执行。应用 HTTP 状态与平台执行结果分别判断，状态 404 等正常返回给 Harness；原始正文用于交付，行为事件只显示路径、状态与字节数。`get_endpoint` / `getEndpoint` 在已配置数据网关时提供短期限定地址并支持流式服务和 WebSocket；脚本预览要求独立工作负载域名。[PTY 与数据通道](runtime-sdk.md)。能力与限制见 [自研 Harness](harness.md)。

暂停环境允许重新连接并显式恢复。生命周期任务可按原 ID 查询或按实例分页列举；工作区快照支持排除路径，不能保存的内容明确失败，传输和对象存储暂不可用则保留重试原因。
