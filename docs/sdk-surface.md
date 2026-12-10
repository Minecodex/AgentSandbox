# SDK 的直接执行结果与一次性调用

[终端、流式服务、持久卷、初始化与模板预热](runtime-sdk.md)提供四语言入口和限制。

[自研 Harness 的完整工具与能力对照](harness.md)包含文件、环境变量、服务访问、续租、暂停恢复、快照和模板 API。未知选项明确报错；不同原生后端的限制以能力报告和原回执为准。

[打开 SDK](demo/index.html#sdk?project=atlas-search) · [命令查回、Metadata 与 Shell](commands-and-sessions.md) · [OpenAPI 草案](contracts/execution.openapi.json)

SDK 保留项目和 Agent 业务会话，普通前台调用直接返回 `Execution`。平台内部的受理、排队、原生回执、证据上传和回收仍独立推进。示例不要求调用方创建 operation，也不要求对普通结果再调用 `job.wait()`。真实服务由 Rust Server、Runner 和来宾执行器提供，四种 SDK 可直接连接私有 API。页面中的离线示例使用相同的调用语义。[运行与安装](platform.md)

[一次调用示例界面](demo/previews/sdk-run-once.png) · [Execution 返回值界面](demo/previews/sdk-execution-result.png)

## 可复用工作区

```python
client = SandboxClient(base_url=server_url, project_id=project, token=token)
session = client.session("agent-session")
box = await session.create_container()
execution = await box.commands.run(["python3", "-m", "pytest"])
print(execution.id, execution.exit_code)
```

前台 `run()` 与 `run_in_session()` 在取得权威执行结果后返回，输出流可以在等待期间持续交给回调。Shell 命令继续使用原 Shell ID，显式传入的单次目录放入选项；省略目录时不重置 Shell 的持久目录。文件 API 直接返回文件提交回执，文件或命令的追踪索引可以随后补传。

每个普通示例只包含用户选择的调用，不附加写文件或其他后续动作。高级异步需求可以显式使用 `commands.submit()` 获取句柄，再等待原结果；这些入口不会改变普通 `run()` 的语义。

项目配置在服务端按字段合并。调用覆盖值优先，其次为模板、项目和平台默认值。只覆盖 CPU 会继续继承内存和磁盘，省略运行类型时在合并完成后决定创建或接入。项目的 ssh 配置可以提供 host、credential_ref、trust_ref 三个默认连接引用。

## 一次性执行

```python
execution = await session.run_once(["python3", "-m", "pytest"])
```

需要覆盖项目默认配置时，显式传入 `SandboxSpec` 和命令选项。创建、执行、原文件冻结和回收由 SDK 与服务端共同封装，调用方不建立 operation 或临时 box 对象。内部沿用操作账本和原后端身份，回收仍以实际删除回执归还容量。

`run_once()` 返回已经确认的命令结果，环境回收或异步文件交付可能仍在完成，分别记录状态。客户端等待超时不会销毁仍在运行的任务，服务端继续持有原租约，确认退出和必要材料固定后再回收。背景命令与持久 Shell 需要可复用工作区；显式连接的既有句柄不因切换示例选项变成一次性资源。

## 统一 Execution

| 字段 | 含义 |
| --- | --- |
| `id` | 原执行器分配的命令 ID。没有可查询原生句柄的前台后端可以为空；后台运行要求可查询句柄。 |
| `operation_id` | 平台追踪关联，不替代原命令 ID。SDK 和服务端自动建立，普通用户无需预先创建它。 |
| `exit_code`、`error` | 已确认结果及原因。后台初始启动确认的退出码为空，终态未知时不填入退出 0。 |
| `logs.stdout`、`logs.stderr` | 本次实际取得的输出。追踪预览、原生日志与完整交付文件的范围分别说明。 |
| `outputs` | 原调用的产物句柄。`list()` 查询、`wait()` 有界等待各文件交付、`download(path)` 下载指定已声明文件，内部自动关联操作与尝试。 |

Go、Python、Rust、Node.js 保留各自惯用字段命名，含义一致。后台调用同样返回 `Execution`，在原命令启动确认时返回 `id`，应用健康单独检查。之后用这个 ID 查询状态、按字节游标读取后台日志或显式中断。

### 非零退出与 SDK 异常

执行器已确认的非零退出仍正常返回 `Execution`，调用方检查 `exit_code`、日志和结构化 `error`；Go 不因此产生非空 `err`，Rust 不因此返回外层 `Err`，Python 和 Node.js 不因此抛出调用异常。需要“非零即失败”的应用可在取得结果后自行判断。参数无效、请求未被受理、能力不支持、传输错误、尚无权威结论和客户端等待超时使用 SDK 异常或相应语言的错误返回，不能伪造命令退出码。

`error` 包含 `code`、中英文 `message`、`source`、`remote_exit_confirmed` 和 `remote_exit_code`。纯 SSH 五次恢复超时是已经约定的策略终态：返回平台退出码 1，`source=policy`、`code=ssh_retries_exhausted`、远端退出未确认且远端退出码为空。它不表示远端原命令已经执行失败；后到原通道回执继续单列，不能改写已公布的策略结案。

### 逐文件交付

```python
execution = await session.run_once(args, opts=RunCommandOpts(outputs=declared_outputs))
report = await execution.outputs.wait()
for item in report.files:
    print(item.path, item.status, item.reason)
    if item.status == "ready":
        downloaded = await execution.outputs.download(item.path)
        print(downloaded.download_status)
```

`wait()` 默认只观察 30 秒，可以用语言对应的 `client_wait_timeout`／`clientWaitTimeoutMs` 显式覆盖，也可取消本地观察。所有文件都成为 `ready`、`missing` 或 `failed` 才算 `settled=true`；某个必需文件已失败、其他文件仍在暂存时，汇总可以是 `failed`，但仍未全部交付完毕。等待超时返回 `ClientWaitTimeout`，携带本次逐文件快照，不重跑命令、不取消上传。已确定的文件缺失或交付失败通过结果报告，不作为整体等待异常。

Go 的 `outputs.Wait(ctx)` 在轮询间隔、等待 HTTP 响应头或读取响应体期间达到上下文截止时间，均返回 `*ClientWaitTimeout`，错误的 `Snapshot` 和返回值携带最近一次完整读取的逐文件报告。首次读取即超时时报告为 `pending`、`settled=false`，没有可确认的文件项。显式取消保留 `context.Canceled`，授权和其他传输错误保留原错误类型。`Release.Wait(ctx)` 同样在 HTTP 请求超时时携带最近一次释放回执。所有这些本地观察结束都不重发命令或撤销远端工作。

`download(path)` 返回该文件的 `download_status`（`downloaded`、`unavailable`、`failed`）、原交付状态、原因和成功时的原始字节；摘要校验失败只影响该项。示例先检查并下载各可用文件，不在首个必需文件失败处退出。命令退出 0 与必需产物交付失败可以同时存在。文件 API 的提交回执提供相同产物句柄。环境删除后仍按原项目、操作和尝试读取，统一随业务会话 7 天到期；查询和下载均不续期。

## RunCommandOpts 与三个时间边界

| 语义 | Python | Go | Rust | Node.js |
| --- | --- | --- | --- | --- |
| 原命令运行上限 | `timeout: timedelta` | `Timeout: *time.Duration` | `timeout(Duration)` | `timeoutMs` |
| 工作区队列等待 | `queue_timeout: timedelta` | `QueueTimeout: *time.Duration` | `queue_timeout(Duration)` | `queueTimeoutMs` |
| SDK 客户端观察上限 | `client_wait_timeout: timedelta` | `ClientWaitTimeout: *time.Duration` | `client_wait_timeout(Duration)` | `clientWaitTimeoutMs` |

命令运行上限仍支持 1 秒至 24 小时。队列默认 30 秒、范围 0–120 秒；显式 0 表示不等待。客户端上限可以为 0，省略表示沿用默认观察方式。Go 使用 `sandbox.Duration(...)` 表达可选时长，区分省略与显式零值。

```python
from datetime import timedelta

execution = await box.commands.run(
    ["python3", "-m", "pytest"],
    opts=RunCommandOpts(
        timeout=timedelta(minutes=2),
        queue_timeout=timedelta(seconds=30),
        client_wait_timeout=timedelta(seconds=5),
    ),
)
```

SDK 将运行上限转换为提交协议的 `run_timeout_ms`，队列上限转换为 `wait_timeout_ms`。客户端等待只属于本地读者，不写入命令请求或参与其幂等身份。超时抛出 `ClientWaitTimeout`，携带当时已经收到的沙箱、命令和平台操作标识；缺少的 ID 保持为空，不推测、不重发、不自动中断。定时器、线程和异步任务的包装由 SDK 内部负责，普通示例不要求调用方实现。

后台标志、工作目录、调用标签、必需证据、输出声明、网络限制和高级调用身份也集中在选项对象。Metadata 仍属于沙箱配置，单次调用限制不会写成永久工作区配置。

## 显式清理

- `close()` 关闭本地客户端与传输资源，远端环境继续遵循原租约。
- `kill()` 接受忙碌工作区的显式终止，返回 `ReleaseReceipt`。同一事务先进入排空并拒绝新提交，取消尚未派发的队列项，再请求中断此沙箱内所有业务会话的原受管前台、后台及 Shell 命令。
- `destroy()` 请求 `kill()`，即使释放请求失败也关闭本地资源；释放异常仍正常向调用方报告，不伪装成确认成功。接入用户已有主机时，只清理平台持有的连接与作业，不物理删除用户机器。

`release.state=pending` 表示已受理，`confirmed` 表示原后端已确认环境删除或平台连接断开。`requested_at` 与 `confirmed_at` 分别记录，未确认的时间为空。`box.get_release()` 查询原回执，`release.wait()` 默认有界观察 30 秒；等待结束不取消远端清理，关闭本地 box 后仍可通过平台控制面查询该回执。容量始终等到后端实际删除确认才归还，必需文件在删除前固定，不等待全部追踪索引补传。重复请求幂等，不切换管理器、不重发业务命令。UI 终止与 API DELETE 遵循同一流程。[释放状态与界面](environment-release.md)

纯 SSH 缺少可查询的原生进程句柄，不能保证断线时能够杀死远端进程。按既定五次重试策略结案后只确认平台连接释放，`command_stop_confirmed=false`；远端结果仍未知，用户 VM 保留。这一限制不能通过关闭本地客户端消除。

可复用工作区默认继续保留，SDK 页可查看上述显式操作的注释示例。普通观察超时不隐式执行这些操作。一次性作业由 `run_once()` 持有清理职责，文件交付和整条业务会话继续采用统一 7 天留存。

四个 SDK 在请求头 `X-AgentSandbox-SDK` 标记客户端语言，控制面在首次受理时记录它用于执行观测筛选；重试保留原调用的标记，未上报的旧记录显示为空。
