# 自研 Harness 接入与能力边界

Harness 负责模型调用、工具选择、业务记忆和任务决策。AgentSandbox 提供执行环境、命令与文件工具、后台服务访问、原调用查回和行为记录。Go、Python、Rust、Node.js SDK 使用相同的控制协议。接入时设置私有 API 地址、项目凭据和业务会话，然后创建或连接工作区；项目授权的管理器决定实际执行位置。

## 一轮工具调用

```python
from agentsandbox import SandboxClient, RunCommandOpts

client = SandboxClient(base_url=server_url, project_id=project, token=token)
session = client.session("agent-run", labels=[{"key": "title", "value": "修复项目测试"}])
box = await session.create_container()
try:
    files = await box.files.list_directory(".", depth=2)
    code = await box.files.read_text("src/app.py")
    version = (await box.files.stat("src/app.py")).version
    # Harness 在此调用自己的模型，得到 updated_code。
    await box.files.write_text("src/app.py", updated_code, expected_version=version)
    result = await box.commands.run(
        ["python3", "-m", "pytest"],
        opts=RunCommandOpts(labels=[{"key": "stage", "value": "test"}]),
    )
    # 非零退出仍返回 Execution，由 Harness 决定下一步。
    print(result.exit_code)
finally:
    await (await box.destroy()).wait()
    await client.close()
```

工具操作经过项目准入和原执行器，不要求 Harness 预先登记每个容器或创建平台 operation。`session_id`、两层标签、步骤键和可选 `traceparent` 用于关联业务。声明产物后，Harness 从 `Execution.outputs` 等待并下载冻结的字节；执行结束、文件交付、证据索引和环境释放分别查询。

## 与 OpenSandbox 的对照

这里比较自研 Harness 可调用的工具能力，不声明 OpenSandbox HTTP、包名、类型或方法逐项兼容。参考 [OpenSandbox 稳定版架构](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/architecture/index.md)、[Python SDK](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/sdks/python.md)及 [Fast Sandbox 检查点](https://open-sandbox.ai/architecture/fast-sandbox/checkpoints)。

| Harness 所需能力 | AgentSandbox 的实现与限制 |
| --- | --- |
| 创建、连接、复用和一次性执行 | 四语言 SDK 提供对应入口。镜像、来源、规格和管理器按字段继承。已有资源保留原绑定，不自动更换管理器。 |
| 命令、非零退出与超时 | 结构化 argv 或相应语言的 Shell 入口；实际非零退出返回 Execution。运行时限、排队上限和客户端观察上限分别设置。 |
| 流式输出与断线查回 | 显式 submit 句柄读取输出事件；后台状态、累计日志与中断使用原命令 ID。前台断流不承诺通过后台日志接口完整重放。大日志与大文件使用声明产物交付。 |
| 环境变量 | 沙箱 `envs` 为普通命令提供默认值，单次命令覆盖。Linux Bash 在创建时继承默认值，单次临时覆盖不写成永久变量。`ASB_` 为内部保留名称。变量值不进入行为事件。 |
| 文件工具 | 文本与二进制写入、读取、分段读取、目录、搜索、stat、重命名、删除和 POSIX 权限。文件 API 限定受控工作区，支持 `/workspace/` 路径归一化；其他位置需由授权命令处理。 |
| 后台服务 | 后台启动确认与应用健康分开。`request_service` 访问同一沙箱的 loopback HTTP 服务，保留操作回执及路径、状态、字节数等事件。 |
| 服务地址 | 配置独立数据入口后，提供流式 HTTP、SSE、WebSocket 和 TCP-over-WebSocket，使用短期限定票据。无独立工作负载域名时脚本预览受限；保留原有有界 HTTP 工具。见 [运行时工具](runtime-sdk.md)。 |
| 交互终端 | Linux 真实 PTY，支持输入、尺寸、中断、后台存活和有界输出游标重连；控制台只读观察。Windows ConPTY 与纯 SSH 无驻留模式不支持。 |
| 工作区与初始化 | Docker named volume / Kubernetes PVC，原生只读挂载与独占租用；固定命令 ID 初始化成功后才可用，失败清理原环境。 |
| 项目预热 | 固定模板版本、真实配额、原子领取与自动补充；领取后的实例只使用一次，结束后销毁。 |
| Metadata 与 Bash | Metadata 合并补丁、每次首次派发的配置快照、Linux 持久 Bash 的目录与环境。Windows、纯 SSH 按实际能力拒绝不支持的操作。 |
| 续租、暂停与恢复 | SDK 返回原生命周期任务，可有界等待和查回。可重新连接已暂停的环境后显式恢复。资源是否暂停由原生后端回执确认。 |
| 快照与模板 | 项目可发布、查询、分页列举和删除模板版本。工作区快照保留文件内容及普通权限，可从原版本恢复。支持排除依赖、缓存等路径；内容限制明确失败。 |
| 资源指标 | SDK 查询实例样本。节点数据注明宿主、Engine、Kubernetes 节点或来宾范围；缺少源保留为空。Kubernetes 可以使用 Resource Metrics API 或显式启用 kubelet summary。 |
| 隔离与出站策略 | 容器、隔离运行时和虚拟机由不同管理器提供。严格网络规则和证据要求参与准入；普通项目允许可选观测缺口。 |
| 尚未等同的能力 | 完整 VM 内存/rootfs 检查点、Jupyter 代码上下文、嵌套隔离会话、自动休眠唤醒、Credential Vault 注入、GPU、任意宿主路径/通用 VM 盘挂载与多副本数据网关没有同等完整接口。运行普通代码、浏览器脚本或模型 SDK 时，所需依赖由镜像或 Harness 安装。 |

因此，自研 Harness 可以将常用的执行、文件和生命周期工具接到本平台；不能把这一结论扩展成所有 OpenSandbox 扩展接口或所有第三方 Harness 的无改动兼容。需要特定扩展时，先检查管理器报告和 SDK 接口。动态 SDK 的未知选项以及服务端未知目标字段会明确拒绝，避免配置被忽略。

[四语言运行时 API、终端、持久卷、初始化、预热与部署前提](runtime-sdk.md)列出新增接口的真实限制。

## 文件与服务访问限制

- 文件路径不能越过工作区，读取和写入不跟随工作负载可替换的符号链接。目录搜索支持 `*`、`?`，返回截断标记；普通命令可以使用镜像内的其他文件工具。
- 单次文件写入最大 16 MiB；分段读取每块最多 1 MiB。分块 SHA-256 校验内容，文件版本标识检查跨分块的一致性。`stat.version` 可用于条件写入；临时文件原子替换保留已有普通执行权限。
- 批量写入逐项执行和留痕，不构成跨文件事务。提供批次步骤键时，各项派生稳定的子键，重试不覆盖已确认的调用。
- 工作区快照最多保存 16 MiB、2048 个目录项。`exclude` 是显式排除路径/通配符数组，没有隐含的依赖目录排除。遇到不能保存的内容会保留失败回执，环境恢复可用状态。该快照不保存虚拟机内存或整个系统盘。
- 下述正文大小限制仅对应 `request_service` 有界工具，独立数据通道使用流式反压，不把载荷存进命令账本。
- 服务调用仅连接该沙箱内的 `127.0.0.1:port`，不自动跟随重定向。请求最多 4 MiB、响应最多 8 MiB，应用 HTTP 请求最长 30 秒。调用可以排队；观察超时不撤回已经发送的请求，不能据此自动重发有副作用的 POST。

## 观测与一致性

`delivery_state` 表示记录与必要材料的交付：`pending`、`complete`、`gap`、`conflict`。`coverage_state` 表示本次采集范围是否完整。仅采样到部分网络连接时，可以同时显示交付齐全和采集范围有限。采样限制不会作为数据丢失放入待处理列表；等待中的材料超过观察窗口、序列缺口、冲突及执行异常分别呈现。

控制台查询分页记录，全局统计由服务端计算。交付状态的摘要投影异步更新，详情仍核对实际来源水位与材料哈希。会话时间线按请求分页，其数量、文件和并发汇总覆盖整个保留会话；文件路径摘要超过 200 项时明确截断。过滤、翻页和观察均不续期。

阶段耗时分别展示环境就绪、排队派发、结果确认、文件交付、证据索引和原生命令执行。平台阶段使用服务端确认时刻，原生耗时使用执行器自己的开始/结束时钟。文件和证据交付可以重叠，各行不相加作为总耗时；缺少回执时保留未知。

快照保存发起 SDK 会话的归属，挂起的生命周期任务参与会话存活判断，避免处理中的材料被统一过期逻辑提前移除。普通查询、命令查回和文件下载不延长 7 天留存。

## 验收方式

`tests/harness.mjs` 在资源预算内准备 HTTP 测试程序，再通过真实 Docker、mTLS Runner 和 Python SDK 执行读取、修改、测试、服务访问、恢复及回收。`tests/runtime_workflow.py` 验证 PTY、重连、只读卷、初始化和单次领取；`tests/streams_workflow.py` 验证流式 HTTP、SSE、双向 WebSocket、凭据隔离和释放撤销。Node.js、Go 和 Rust 的同类原生用例由 `tests/languages.mjs` 运行。此类用例验证沙箱工具循环，不模拟实际模型质量，也不替代 gVisor、Kata、Firecracker 和 Windows 宿主的真机验收。各驱动的实际验证范围见 [执行平台](platform.md)。
