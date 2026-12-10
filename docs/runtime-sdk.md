# 自研 Harness 的运行时工具

平台只承担执行与观察。模型调用、业务任务、Agent 记忆以及何时重试由用户自己的 harness 决定。初始化、命令、文件、终端和服务通道均绑定原项目和原实例，不自动换管理器。原生能力以 `/managers/{id}/capabilities` 为准。

## 接口对应

| 功能 | Python | Node.js（22+） | Go | Rust |
| --- | --- | --- | --- | --- |
| 创建持久卷 | `client.create_volume` | `client.createVolume` | `Client.CreateVolume` | `Client.create_volume` |
| 查询 / 删除卷 | `get_volume` / `delete_volume` | `getVolume` / `deleteVolume` | `GetVolume` / `DeleteVolume` | `get_volume` / `delete_volume` |
| 挂载工作区 | `workspace_volume={"id": id}` | `workspaceVolume: {id}` | `Options.WorkspaceVolume` | `Options.workspace_volume` |
| 初始化 | `initialization={"commands": [...]}` | `initialization: {commands: [...]}` | `Options.Initialization` | `Options.initialization` |
| 打开终端 | `box.open_terminal` | `box.openTerminal` | `Box.OpenTerminal` | `Workspace.open_terminal` |
| 恢复终端句柄 | `box.terminal(id)` | `box.terminal(id)` | `Box.Terminal` | `Workspace.terminal` |
| 连接 / 观察 | `terminal.connect` / `events` | `terminal.connect` / `events` | `Terminal.Connect` / `TerminalChannel.Next` | `Terminal.connect` / `TerminalChannel.next` |
| 输入 / 尺寸 | `write` / `resize` | `write` / `resize` | `Write` / `Resize` | `write` / `resize` |
| 分离观察 / 停止 | `disconnect` / `close` | `disconnect` / `close` | `Disconnect` / `Terminal.Close` | `disconnect` / `Terminal.close` |
| HTTP / 原始 TCP 通道 | `box.open_channel(port=...)` | `box.openChannel({port})` | `Box.OpenChannel` | `Workspace.open_channel` |
| 应用 WebSocket | `box.connect_service` | `box.connectService` | `Box.ConnectService` | `Workspace.connect_service` |
| 配置 / 领取预热 | `configure_prewarm` / `session.acquire_warm` | `configurePrewarm` / `session.acquireWarm` | `ConfigurePrewarm` / `Session.AcquireWarm` | `configure_prewarm` / `Session.acquire_warm` |

创建卷返回已受理记录，先查询至 `ready` 再挂载。Python 提供 `wait_volume`；其他语言按原卷 ID 有界轮询。删除至 `deleted` 才算原生删除已确认。终端也先取得后台命令启动回执，再打开数据连接；一个操作的固定步骤键可以查回原终端，不得因客户端等待超时而再次创建。

## 持久工作区与初始化

```python
volume = await client.create_volume("repo", "docker-manager", 2,
                                    idempotency_key="create-repo-volume")
await client.wait_volume(volume.id)
box = await session.create_container(
    manager_id="docker-manager", image="your-coding-image:version",
    workspace_volume={"id": volume.id},
    initialization={
        "commands": [{"type": "exec", "argv": ["sh", "-c", "mkdir -p src"]}],
        "timeout_ms": 60000,
    },
)
print((await box.get_info()).initialization)
```

SDK 创建时自动绑定业务会话，实例和会话时间线展示初始化步骤及 trace/span；匹配步骤键的重复创建不续期。预热初始化保留原预热时钟，领取后关联业务会话，不计入领取后的初始化执行耗时。

初始化占用项目并发；预热准备也参与配额和并发记账，不会绕过普通命令的限制。

初始化最多 16 个前台命令，每步最长 300 秒。命令逐步留下原命令 ID、状态、时间、有限输出和文件变化；原生初始化缓存随实例确认释放清理，控制面回执仍按业务会话保留七天；后续创建轮询只恢复原命令。全部成功后实例才成为 `running`；非零退出、取消或执行错误使初始化失败，原实例进入清理。观察超时与初始化执行失败分开。普通镜像 entrypoint 被执行器替代；自定义启动步骤通过初始化明确配置，长期服务再用后台命令启动。

持久卷目前是 Docker named volume 或 Kubernetes PVC，固定挂载到 `/workspace`。同一卷同一时刻只租给一个实例，包括只读挂载。实例必须按原生释放回执确认终止才可重新挂载或删除；确认从未创建原生对象的失败不占用卷，暂停不释放卷。单纯升级 guest / probe 镜像或指标配置会保留原卷身份并更新管理器代次；切换连接端点、身份或命名空间会拒绝，需先显式迁移数据。`read_only=true` 由原生只读挂载强制，文件写入和命令写盘据实失败。已有卷不能同时从源码重新播种，也不能在只读卷上运行初始化。

`persistent_storage_gib` 是独立于产物的项目声明配额，默认 100 GiB。Docker local volume 不保证硬容量限制；PVC 请求容量，实际容量与硬限制取决于 StorageClass 和存储实现，不能把声明值当实测磁盘使用量。现有本机 / SSH 目录继续用已授权的 `inPlace` 接入。此版本不接受任意宿主路径，不提供通用 VM 磁盘热插拔、GPU 挂载和外部卷导入。工作区真实文件不会随七天追踪清理，删除卷是独立的数据删除动作。

## PTY

```python
terminal = await box.open_terminal(opts={"idempotency_key": "debug-terminal"})
await terminal.connect()
await terminal.resize(100, 32)
await terminal.write("npm test\n")
async for event in terminal.events():
    if event.type == "output":
        print(event.data.decode(errors="replace"), end="")
```

Linux 使用真实 PTY，默认交互 Bash；可以提供 argv。与持久 Bash 的逐条 `run_in_session` 不同，PTY 支持实时输入、Ctrl-C 和尺寸调整。命令归属、运行时限、后台并发、中断和排空继续走原执行账本。`disconnect()` 关闭观察连接，`close()` 请求停止原命令。保存终端命令 ID 与最后消费的字节游标后可重新连接；不自动重发输入。

重放窗口最多约 1 MiB，超过窗口返回 `gap` 和最早可用游标。终端本地合并日志最多 4 MiB，结果标注截断；不会声称无限完整回放。数据协议为 WebSocket binary frame 内的逐行 JSON：`input`（base64）、`resize`、`interrupt`；输出为 `output`、`gap`、`heartbeat`、`exit`。每条数据消息上限 256 KiB，单次输入最多 32 KiB。原始输入不进入行为追踪，程序回显仍可能出现在输出中。控制台只观察 SDK 已创建的终端，不提供手动输入或新建交互进程。Windows ConPTY 和纯 SSH 无驻留执行器场景明确不支持此 PTY 接口。

## 服务数据通道

`request_service` 保留原有有界 HTTP 工具：4 MiB 请求、8 MiB 响应、最长 30 秒，并产生命令回执。配置数据网关后，`get_endpoint` 和 `open_channel` 返回短期地址及空认证头，支持流式 HTTP、SSE、应用 WebSocket。原始 TCP 通过 `connect_url` 的 WebSocket 二进制流桥接。网关只连接原沙箱的 `127.0.0.1:port`，不会接受任意宿主地址，也不跟随应用重定向。

项目凭据撤销也会拒绝原票据的新连接，活动通道在最多约五秒内结束。

每次 HTTP 请求或 WebSocket 连接有独立访问记录、trace/span、项目、会话、路径、时间、状态和双向字节计数。SDK `open_channel` 继承会话标签，可设置调用级 `labels`，并显式传 W3C traceparent。Python / Node 直接传 labels；Go 使用可选 `ChannelOpts`，Rust 使用 `open_channel_with` / `Terminal.connect_with` 的 `ChannelOpts`。复用地址的每次 HTTP 请求仍分配独立子 span；记录保存当时的两层标签和 SDK 来源，可分别过滤。容量不足、原通道不可用等已授权失败也记录状态及原因。请求头、请求体和响应体不作为完整观测载荷留存。控制头、平台认证头不转发；受限路径预览也不转发 Cookie。票据限定原实例、管理器代次、端口或终端、读写范围和有效期，最长 15 分钟并受实例租期限制。使用票据本身就是授权，因此不要公开分享。过期重新取票；已知操作与终端可以继续查回。

首个响应头最多等待 30 秒，数据随后流式转发。通道使用有界缓冲和反压，不受有界 HTTP 工具的正文大小限制。项目默认最多 32 个通道（`stream_parallel` 可设 1–256），网关全局 256、单 Runner 128。网关或网络中断会关闭数据连接，保留原执行。实例到期、开始排空、管理器停用或代次失配会终止通道；不自动重放 HTTP POST 或切换到另一实例。

执行控制、流式数据和异步索引分开。最小访问归属先持久化，传输中批量更新活动和字节数，结束确认关闭；数据块不等待索引与对象存储。网关异常退出后，失联记录标为 `gateway_disconnected`，不会伪造成功结束。活动数据连接参与会话存活；结束后与同一会话的执行和材料统一保留七天。只读列表和回放查询不续期。

## 项目模板预热

先发布不可变模板版本，再设置 `template_id`、`manager_id`、`desired`（0–32）和 `ttl_minutes`。`desired=0` 停止补充并排空未领取环境；四语言 `delete_prewarm` / `deletePrewarm` / `DeletePrewarm` 可移除配置，已领取实例继续运行。预热由后台协调器按实际项目和管理器预算创建，初始化成功才记为就绪；配额不足显示 `last_error`。领取事务锁定一个原实例及原步骤键，重复同一领取键返回同一个实例。领取后的工作区用完销毁，永不放回；后台只补全新环境，避免跨 Agent 留下脏文件。持久卷和本机 / SSH 接入不进入预热。

模板版本、项目配置或管理器代次变化会使未领取实例失效；已领取实例保持原绑定。池空返回 `WarmUnavailable`，由 harness 明确选择等待或冷启动。平台不会自动换后端，也不要求用户手动登记每个实例或资源池。预热是本平台内部维护目标，与 OpenSandbox 实验性客户端 pool 的维护位置不同，不构成 API 兼容承诺。

## 私有部署数据入口

```yaml
server:
  replicas: 1
dataGateway:
  enabled: true
  publicOrigin: https://preview.internal
  domain: workload.internal
service:
  dataPort: 8081
```

数据地址必须与控制台 origin 分开，并能从实际 SDK / 浏览器所在网络访问；内网容器不能把自身的 127.0.0.1 当作 Server 的地址。私有网关将数据监听器 8081 的 HTTP/1.1 和 WebSocket 原样转发，保留 Host、Upgrade，不缓冲 SSE。Runner 经原 mTLS 8443 长轮询并回连，无需向外暴露来宾端口。`ASB_DATA_PUBLIC_ORIGIN`、`ASB_DATA_BIND`、`ASB_DATA_DOMAIN` 是不经 Helm 时的对应变量。

Python 与 Rust 数据连接同样读取 `SANDBOX_CA_FILE` 并校验服务证书；Node 使用启动时的 `NODE_EXTRA_CA_CERTS`，Go 使用系统信任。终端协议消息限制与应用 WebSocket 消息分开，Python / Go / Rust 的应用连接默认可接收 16 MiB 消息，原始数据中继持续使用有界块。

不配置 `domain` 时，路径式预览提供 `sandbox` CSP，网页脚本禁用。需要脚本预览时，为 `*.workload.internal` 配置独立工作负载域名、DNS、私有证书和入口；不要与控制台共用 Cookie 域或可信应用域。票据作为独立主机名前缀，使不同预览有独立 origin；应用需适配自身的跳转地址。此版本的数据通道注册表在进程内，启用时 Chart 强制一个 server 副本及 Recreate 更新；升级断开观察，控制与原命令回执仍持久。多副本高可用网关是明确未实现的扩展，不能只调大副本数。

Kubernetes Runner 需在工作负载命名空间拥有 PVC 的 get/create/delete 权限，存储通过默认 StorageClass 或管理器 `storage_class` 选择。可用能力需以宿主验收为准：Docker 与 Kubernetes 的原生工具循环可自动验收；gVisor、Kata、Firecracker 和 Windows 仍需要各自有相应设备、驱动与镜像的宿主验收。
