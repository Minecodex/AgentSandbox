# Agent Sandbox 平台设计与交互 Demo

[自研 Harness 接入与 OpenSandbox 能力对照](harness.md)

本平台面向需要回答「哪个项目的 Agent 在哪台资源上做了什么」的开发者和运维人员。控制台只有一个超级管理员，负责管理各项目和执行管理器。每个项目通过自己的 SDK 凭据使用获准的管理器，SDK 按需创建环境或连接已有主机。四种语言的 SDK 共用调度和作业协议，控制台把资源占用、执行结果和可核对的行为证据关联起来。[打开交互 Demo](demo/index.html)

[后台命令与按 ID 查回](demo/index.html#sdk?project=atlas-search&workflow=background-command) · [Metadata 与持久 Shell](commands-and-sessions.md) · [后台服务与执行策略](background-services.md) · [直接 Execution 与 run_once](sdk-surface.md) · [从源码构建并下载 ZIP](demo/index.html#sdk?project=atlas-search&workflow=source-build&lifetime=job) · [打开 SDK，体验同一工作区的三次调用](demo/index.html#sdk?project=atlas-search) · [演练创建回执丢失与回收](demo/index.html#sdk?project=atlas-search&manager=mgr-core-docker&scenario=recovery&task=append&session=receipt-review&traceparent=00-0123456789abcdef0123456789abcdef-76543210abcdef01-01) · [逐步核对回执与生产验收](execution-loop.md) · [查看「夹具核验」会话时间线](demo/index.html#traces?tab=timeline&project=atlas-search&session=sess-7cf2a0) · [OpenAPI](contracts/execution.openapi.json)

**执行和 trace 可以异步。** 接受作业、预留容量、确认退出等关键状态需要先持久化。Span 导出、差异上传和查询索引可以后台完成。因此同一条作业可以同时显示「执行成功」和「证据补传中」。普通项目在可选采集不可用时照常执行，详情单列涉及的来源和原因。项目或调用声明为必需的证据会参与派发前检查。仅通过 SSH 接入时，页面可以确认命令回执，脚本内部文件修改的归因还需要远端采集。

Demo 使用浏览器中的合成资源、指标、命令结果和事件。各列表默认汇总全部项目，实例、模板、操作和回执均显示项目归属，项目选择在当前列表生效。真实 Server、原生 Runner、Web 与四语言 SDK 的运行方式见[执行平台](platform.md)和[安装说明](../deploy/README.md)。

SDK 的已确认非零退出正常返回 `Execution`，产物通过 `Execution.outputs` 逐文件交付；显式终止支持忙碌工作区，所有会话的原受管命令排空后按后端回执归还容量。`kill()`／`destroy()` 返回区分受理与实际确认的释放回执，`destroy()` 始终关闭本地资源。[结果、错误与产物句柄](sdk-surface.md) · [终止状态与释放界面](environment-release.md)

各工作区的项目筛选口径、创建时的项目归属，以及 OpenSandbox、CubeSandbox、Daytona 的流程对照均记录在控制台说明中。[列表项目筛选](console.md#project-filters) · [上游工作流对照](console.md#upstream-workflow) 各类管理器的真实接入条件见[项目授权与管理器接入](resource-managers.md)。服务端设计参考 OpenSandbox 1.2.1 和 TencentCloud CubeSandbox v0.8.0 的节点、实例、模板、快照及执行接口。

| 界面 | 可以体验的行为 |
| --- | --- |
| [运行总览](demo/index.html#overview) | 查看全平台管理器健康、就绪节点、托管容量、活动沙箱和需要调查的执行，直接定位对应节点或操作。 |
| [资源管理器](demo/index.html#managers) | 接入 Docker、Kubernetes、Firecracker、Windows 虚拟化、工作站或 SSH 连接器。模拟验证后自动接收节点报告，在「节点与容量」查看心跳、CPU、内存、磁盘、预留及采样趋势。 |
| [项目列表](demo/index.html#projects) | 使用「执行配置」授权管理器，设置默认运行类型、镜像、规格、TTL、SSH 目标和项目必需证据。项目配额、并发和凭据仍独立管理。 |
| [沙箱实例](demo/index.html#instances) | 按镜像与规格直接创建，或从模板、快照启动，也可接入本机或已有 SSH 主机。列表展示实例来源，详情关联管理器、节点、后端标识和操作记录。 |
| [模板与快照](demo/index.html#templates) | 发布可复用环境模板，保留不可变版本，按快照保存的镜像、规格及工作区内容恢复新实例。 |
| [执行观测](demo/index.html#traces) | 先看操作、结果、耗时及实际证据，可查看文件差异、出站目的地和输出。按会话标题或两层标签筛选，展开诊断核对后端回执。 |
| [SDK 接入](demo/index.html#sdk) | 默认创建或复用一个工作区，下一次调用可接着处理已有文件。也可选择一次性作业。支持后台命令启动确认、按 ID 查回、增量日志和显式中断，提供沙箱 metadata 与独立持久 Shell。四种语言的示例跟随所选参数更新，普通前台调用直接返回 Execution，一次性作业使用 run_once。 |

| [项目执行配置](demo/index.html#projects/atlas-search?action=execution) | [管理器节点与容量](demo/index.html#managers/mgr-core-kubernetes?tab=nodes) | [按需创建实例](demo/index.html#instances/new?project=atlas-search) |
| --- | --- | --- |
| [![项目执行配置](demo/previews/execution-settings.jpg)](demo/previews/execution-settings.jpg) | [![管理器节点与容量](demo/previews/manager-nodes.jpg)](demo/previews/manager-nodes.jpg) | [![按镜像创建](demo/previews/create-instance.jpg)](demo/previews/create-instance.jpg) |

[运行总览](demo/previews/overview.jpg) · [项目列表](demo/previews/projects.jpg) · [管理器清单](demo/previews/managers.jpg) · [模板与快照](demo/previews/templates.jpg) · [按会话查看](demo/previews/sessions.jpg)

### 私有地址与文件操作

SDK 在「连接与凭据」配置私有 Server 的完整 API 地址，示例为 `http://192.168.10.20:8080/api/v1`。管理器继续分别配置 Docker、Kubernetes、SSH 或工作站的实际内网端点。保存 Server 地址后，四种语言的示例同步更新。离线页面在浏览器中模拟调度。[配置私有 Server](demo/index.html#sdk?project=atlas-search&tab=connection)

控制台的沙箱文件页面用于只读查看。Agent 通过 SDK 的文件 API 或命令执行写入。SDK 接入页提供模拟调用，用于体验会话、执行结果与取证链路。外部工具修改文件导致的错误按执行回执展示。

### 用同一工作区读、改、测

1. 打开 Atlas Search 的「SDK 接入」，保留「可复用工作区」和「读取工作区清单」，模拟执行。第一份回执显示执行结果和所属工作区，实例自动出现在项目的实例列表中。[打开示例](demo/index.html#sdk?project=atlas-search)
2. 在操作详情点「在此沙箱继续」，选择「编辑工作区文件」，给 `notes.md` 写入一行文字。详情显示经校验的改动。再点「在此沙箱继续」，选择「运行工作区测试」。检查脚本读取当前文件，输出 PASS 或 FAIL 和相应结果。三次调用共享沙箱 ID，各有自己的操作号、Span 和结果。[SDK 预览](demo/previews/sdk.jpg) · [文件改动预览](demo/previews/trace.jpg)
3. 点会话标题可查看整场会话的行为时间线，展开查看操作、文件变化、输出或出口记录。从时间线可切回操作表。要查命令 ID、后端对象、退出和释放回执、证据来源水位，可在该操作展开「诊断详情」。完成后在实例详情终止工作区，或等租期结束。下一次需要干净环境时选「新建另一个工作区」。
4. 需要用完即回收时，选择「一次性作业」。项目也可以接入已有工作站或 SSH 主机，结束连接后由用户继续管理主机。新项目尚未接入时，在 SDK 点「授权管理器」，保存授权后会回到原调用草稿。[项目与管理器](resource-managers.md)

### 让后台服务和后续命令一起运行

SDK 可以在可复用工作区启动后台命令，取得原生命令 ID 后继续提交普通命令，应用健康另行检查。命令与后续调用各有操作号，在会话时间线中展示重叠关系。请求停止后先保留「停止中」，取得原执行器的整组进程退出回执后才释放服务并发槽。普通命令的父 Shell 先退出时，也要等待受管后代结束。服务占一个项目执行槽，实例资源只预留一次。

新环境默认继承目标网络，已有明确限制继续参与准入。选定管理器离线、能力不符或容量不足时直接返回原因，由调用方明确选择新请求。[试用后台服务](demo/index.html#sdk?project=atlas-search&workflow=background-command) · [服务、网络与管理器规则](background-services.md)

### 沙箱 Metadata 与持久 Shell

Metadata 是沙箱的字符串映射，创建时可配置，随后按合并规则修改或删除，并可在实例列表过滤。会话和调用的 labels 继续独立保存。持久 Bash Shell 有自己的 ID，连续命令保留目录和显式环境变量；每次执行仍有独立操作和 Span，实例到期或会话关闭后不恢复旧进程。[使用与边界](commands-and-sessions.md)

### 从源码交付可下载文件

编码任务可从 SDK 主机工作树的隔离副本、固定 Git 提交或明确选择的本机／SSH 已有目录开始。工作树包含已跟踪文件当前的修改，新文件可以逐项选入。调用方预先声明要取回的文件。构建退出后，控制台分别显示执行结果和文件交付状态；即使一次性沙箱已经回收，仍可凭项目及操作号下载已暂存并核验的完整文件。[源码、构建与产物交付](source-and-delivery.md)

### 统一 7 天留存与产物容量

会话以最近一次真实请求或状态推进作为最后活动时刻，整组记录与内容共用之后 7 天的到期时间。查询、下载和幂等查回不会续期。SDK 以原沙箱和命令 ID 查回仍可连接的执行器；平台高级诊断与交付文件在同一窗口内可查询。过期后只提示记录已不存在或超过留存期。[统一留存规则](retention-and-storage.md) · [查看产物存储配置](demo/index.html#projects/atlas-search?tab=storage)

项目产物存储默认 1 GiB，单文件上限 256 MiB，均可在项目设置调整。先清理已过期内容，未到期文件保留至承诺截止。已知不足的新必需交付在准入时拒绝，执行后才发现的超额单独显示交付失败。普通文本预览超限时明确标出截断或缺口。

### 会话中出现等待、中断或拒绝时

打开「执行观测 → 会话 → 夹具核验」。示例包含两个工作区中有时间重叠的执行，以及一次因缺少必需证据而未执行的请求。展开一条操作即可看已交付的文件或网络证据。一项操作的排队时间、执行时间和证据投递时间分别显示。[直接打开时间线](demo/index.html#traces?tab=timeline&project=atlas-search&session=sess-7cf2a0) · [时间线预览](demo/previews/session-timeline.jpg)

工作区忙时默认最多等待 30 秒。SDK 常规恢复保存原沙箱 ID、命令 ID 及后台日志游标，重新连接后查询状态与日志。平台操作号和步骤键仍可在高级诊断查账本。只剩业务会话 ID 时只能列候选记录，不能自动重发。[等待回执预览](demo/previews/queue-receipt.jpg) · [按步骤键查回预览](demo/previews/step-recovery.jpg) · [等待与恢复规则](execution-loop.md#session-lifecycle)

客户端停止等待只结束本次观察，后台命令继续。需要限制实际运行时间时，单独设置服务端运行时限。纯 SSH 断线时按 1、2、4、8、16 秒的退避间隔最多核对原回执五次，五次均超时才由平台判定退出 1，页面可查看每一轮及结案原因。[试用 SSH 五轮核对](demo/index.html#sdk?project=atlas-search&manager=mgr-core-ssh&mode=attach&runtime=ssh&scenario=disconnect) · [时限与 SSH 判定](execution-loop.md#execution-supervision)

### 普通项目遇到观测缺口时

工作区差异和出口目的地默认尽量采集。试用「可选证据采集暂不可用」场景并追加操作标记，可以同时看到成功回执和缺失的文件证据。进入项目「执行配置」将工作区差异设为必需，或在单次调用勾选同一要求，使用相同采集条件会在派发前被拒绝。详情分别说明尚未采集的内容、可以重投的事件，以及仍待确认的命令结果。[缺口预览](demo/previews/optional-evidence.jpg) · [体验缺失证据](demo/index.html#sdk?project=atlas-search&manager=mgr-core-docker&scenario=captureUnavailable&task=append) · [判定规则](execution-loop.md#evidence-policy)

Demo 的连接、容量、命令和出口均在浏览器中模拟。HTML 可直接离线打开，状态保存在当前标签页。旧版项目的运行历史和凭据会保留，升级后需在「执行配置」重新确认管理器授权，因为旧池只覆盖该管理器下的一部分容量。

### 维护 Demo

直接查看已打包页面无需安装依赖。修改源码时，在 `docs/demo` 目录使用 Node.js 24 或以上版本。

```sh
npm ci
npm run check
npm run build
npm test
```

浏览器自动化测试直接打开本地 HTML，覆盖从 SDK 授权后恢复草稿、同一工作区连续读写与测试、必需证据准入、可选证据缺口、管理器重连后的租约处理，以及 SSH 断线和跨项目隔离。测试支持本机 Chrome、Edge 或 Chromium，也可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定浏览器。[前端源码](demo/src/) · [测试](demo/test/) · [第三方资源许可](demo/assets/THIRD_PARTY_NOTICES.txt)

## 六种执行环境

将资源归属、执行位置、隔离机制、连接方式和操作系统分别记录。这样，用户已有的 Windows VM 可以通过 SSH 接入，同一 Kubernetes 管理器也可以报告经过验证的 gVisor 和 Kata 能力。参考项目的 Stars 为 2026 年 11 月查询时的约数。

| 入口与环境 | 资源所有权及执行位置 | 可借鉴的实现 |
| --- | --- | --- |
| 本机原生 Shell | 由用户选定的工作站执行器启动受限子进程。本机指该执行器注册的设备，用户授权的目录决定文件范围。 | [Anthropic srt · 7.2k](https://github.com/anthropics/sandbox-runtime) |
| 本机 Docker / Kubernetes | 节点在指定 Docker 守护进程或集群创建容器、Pod，平台回收自己创建的工作负载。沙箱内的执行服务统一命令和文件接口。 | [OpenSandbox · 17.9k](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/architecture/index.md) |
| gVisor / Kata | 容器配置额外的隔离运行时。gVisor 可从应用内核采集事件，Kata 通常以 Pod 为 VM 隔离单位，进程级证据需考虑来宾内采集。 | [gVisor · 20.1k](https://gvisor.dev/docs/user_guide/runtimemonitor/) · [Kata · 9.2k](https://github.com/kata-containers/kata-containers/blob/main/docs/design/virtualization.md) |
| 用户已有 VM，经 SSH 接入 | 项目提供目标主机和凭据引用，连接时核对主机身份，通过 SSH 执行，文件操作另需 SFTP 或驻留执行器。结束会话时清理平台作业并断开连接，机器仍归用户所有。 | [Teleport · 21.1k](https://goteleport.com/docs/enroll-resources/server-access/openssh/openssh-agentless/) |
| Firecracker MicroVM | 平台在具备 KVM 的节点上从模板创建 Linux 来宾，节点维护 VM 与资源租约，来宾执行器维护进程和文件。 | [Firecracker · 38.2k](https://github.com/firecracker-microvm/firecracker) · [E2B Runtime 的 envd](https://github.com/e2b-dev/runtime) |
| Windows VM | 平台创建 Windows 来宾，执行器处理 PowerShell、Windows 路径、ACL 和进程树。可从 Linux 宿主用 QEMU/KVM 启动，资源接口保留来宾与宿主两个范围。 | [dockur/windows · 54.3k](https://github.com/dockur/windows) · [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) |

Go、Python、Rust 和 Node.js SDK 可共用创建/接入、调度请求、结构化命令、显式 Shell、文件操作、状态、取消和结果订阅协议。按语言封装异步或流式接口，执行和证据采集集中在对应执行器。打开环境时分别返回**执行能力**、**观测能力**及本次授权范围，必需能力缺失时在派发前返回明确原因。例如，能够写文件、能生成工作区净差异、能把每次写入归到具体调用，是三种不同能力。快照声明能保存磁盘还是进程内存。销毁托管实例与断开用户已有资源是两个独立操作。[OpenShell Driver 能力协商](https://docs.nvidia.com/openshell/latest/extensibility/drivers) · [OpenSandbox 后端能力差异](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/api/implementation-compatibility.md)

## 管理器如何分配执行环境

1. **接入管理器。** 管理器记录端点、凭据引用、命名空间或虚拟化范围、配置代次及已验证能力。Docker、Kubernetes 或节点执行器提供节点报告；同一节点上的不同运行时共用容量。原生 Kubernetes 管理器可填写已有预热池引用。自有管理器依据原生节点的实际能力和已导入模板执行准入。
2. **按项目准入。** 项目授权管理器，同时维护并发、CPU、内存和磁盘配额。SDK 提交默认或调用级规格。服务端核对凭据、授权、运行类型和容量，对托管工作负载预留资源，对本机或 SSH 作业只计调用并发。
3. **创建或连接。** Docker 管理器在对应 Engine 创建容器，Kubernetes 管理器提交工作负载并取得实际 Pod UID 和节点。自管 KVM 或 Windows 管理器在报告可用的宿主上启动来宾。SSH 连接器使用本次目标和凭据引用连接已有主机。本机 Shell 在已授权工作站执行。
4. **定位与回收。** 平台保存项目、操作、尝试和管理器绑定。收到原后端回执后关联实际节点、沙箱及后端对象或命令 ID。退出确认释放作业并发槽，托管环境的物理预留等到删除确认才归还。复用常驻实例保留原有预留，接入的主机断开本次连接。连接中断时按原尝试查回结果。纯 SSH 连续五轮查回超时后，平台按退出码 1 结案并释放平台作业槽，远端退出状态仍标为未知。

管理器详情展示节点报告的容量、已预留量、实测用量及采样时间。调度依赖可用预算和心跳。SSH 通道缺少采样时展示未知。生产部署若能通过多个端点看到同一物理节点，需要按提供方的稳定身份合并或明确划分可用容量。

| 指标 | 需要记录的口径 |
| --- | --- |
| CPU | 在采样窗口内以核数表示占用。若显示百分比，注明对应的宿主可用核数或工作负载配额。 |
| 内存 | 标注宿主已用、容器工作集或来宾已用及其上限，区分实测与为作业预留的 GiB。 |
| 磁盘 | 明确节点文件系统、容器可写层、工作卷或来宾卷的已用与容量。读写流量另作 I/O 指标。Kubernetes Resource Metrics API 提供 CPU 和内存，卷和磁盘指标需要单独采集。 |
| SSH 与汇总 | 只有取得授权的探测命令或驻留执行器才提供对应指标。缺失记为未知，零值保留为有效观测。宿主、容器和来宾若共享物理容量，资源树标出父子关系，汇总选单一范围。 |

[Kubernetes 资源指标](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/) · [资源请求与调度](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/) · [Docker stats 字段](https://docs.docker.com/reference/cli/docker/container/stats/)

## 执行与异步追踪的一致性

`project_id` 由 SDK 选择、服务端鉴权，`session_id` 串起同一业务会话。一次用户指令或工作流使用 `trace_id`，SDK、Server、执行器按 `traceparent` 传播父子 span。外部 Agent 的模型或工具也要接入相同上下文，才能展示其阶段。独立、持续查询的 `operation_id` 标记一次逻辑操作，`attempt_id` 区分获准执行的尝试。管理器、所属分组、节点、配置代次和后端标识随尝试留存。项目之后更改默认管理器或撤销授权，仍可按当时的项目与执行位置查询。会话标签与调用标签分别留存。[SDK 标签与筛选规则](console.md#sdk-labels) · [W3C Trace Context](https://www.w3.org/TR/trace-context/) · [OpenTelemetry trace 模型](https://opentelemetry.io/docs/concepts/signals/traces/)

```mermaid
flowchart LR
    A["SDK 提交操作"] --> B["项目鉴权、按能力预留资源"]
    B --> C[("作业、租约、待派发消息同事务写入")]
    C --> D["执行器核对代次、持久记录、执行"]
    D --> E[("确认的执行终态与 outbox 同事务写入")]
    E --> F["SDK 查询结果 / 控制台执行状态"]
    C -.-> G["异步消费、去重、补传"]
    D -. "本地事件和冻结的材料" .-> G
    E -.-> G
    G --> H["行为时间线、文件差异、证据水位"]
    F --> I["按项目、会话、操作和资源核对"]
    H --> I
```

**快速路径。** 客户端为一次提交提供幂等键。相同项目、相同键和相同请求内容返回原 `operation_id`，参数冲突则拒绝。控制面把状态转换和对应的待发事件放入同一个本地事务（transactional outbox）。执行器先将操作、尝试和租约代次写入自己的持久日志，再启动进程，记录退出与材料引用后回报。服务端只有在提交有效代次的退出回执后，才向 SDK 确认权威终态。正常路径只等待必要的小记录，以及该操作承诺在本地冻结的证据。网络导出、全文上传和索引更新另行处理。[事务性 outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)

**异步交付。** Outbox 或执行器的磁盘队列在收到持久确认前保留消息，按至少一次投递。每个事件带稳定的 `event_id`、所属项目、操作、尝试、来源流和流内递增的 `seq`。重发复用原序号。执行器重启后从日志续传，无法恢复原流时登记新代次并保留缺口。消费者对事件 ID 和流位置设唯一约束，写入事件和推进游标使用同一事务。重复的相同事件可安全确认，同一位置出现不同内容要报出冲突。索引保留乱序到达的事件，水位只推进到连续已收到的位置。例如已收 1、3，水位为 1，重连后补齐 2 才能推进到 3。不同来源的顺序依赖父子关系及尝试版本，旧代次的迟到事件只补充原尝试的历史。

**何时显示「证据齐全」。** 尝试开始时固定采集能力、必需来源和内容策略。每个必要来源结束时写入尾序号及材料清单。只有连续水位都达到各自尾序号，必需材料已落库且其哈希核对成功，界面才显示齐全。作业成功而尾标尚未到达时显示补传中，超过补传窗口且确认不可恢复的缺口显示部分缺失，并列出来源或序号范围。因策略关闭的 HTTP 正文等材料显示未采集。一个任务的 trace 允许采样，承诺审计的作业状态和事件元数据应独立持久化。[OpenTelemetry 队列与丢数条件](https://opentelemetry.io/docs/collector/resiliency/)

**性能成本和故障边界。** 文件 API 可用版本条件写入，并把可重读的前后版本固定在持久暂存区。对命令执行产生的净变化，后台读取已冻结的工作区版本生成 diff。执行结果可以先返回，暂存区需要跨越实例释放保留到材料确认。临时沙箱过早销毁、节点永久丢失或队列满都会使未持久保存的材料丢失。要求完整审计的作业应预留暂存空间，无法持久记账时停止接单。尽力采集的作业可以继续执行，并显示实际缺口。队列设容量上限，重放限速，避免网络恢复后上传积压挤占执行资源。若进程可能已经产生副作用、执行器却在写退出回执前中断，状态保持待确认，凭原操作和尝试对账。纯 SSH 连续五次查回原回执超时后，以原因 `ssh_retries_exhausted` 和平台退出码 1 结案。由于远端可能仍在运行，后续有副作用的动作仍须核对原请求。命令超时、取消请求送达及确认整组进程退出分别记录。[截断流误判成功的报告](https://github.com/opensandbox-group/OpenSandbox/issues/2976) · [回调异常后执行继续的报告](https://github.com/e2b-dev/E2B/issues/2154)

**耗时与可见延迟。** SDK 测用户等待的墙钟耗时，各节点用本地单调时钟测排队、启动、执行和暂存时间。并行阶段保留重叠。事件分别保存源端发生、服务端接收和索引完成时间。用服务端时刻计算终态可查到证据齐全的延迟，跨机时钟有偏差时保留误差提示。运维应分别看各后端的执行 P95、等待和冷启动、失败/失联率、采集队列积压、丢失和补传延迟。在目标机器上对照关闭导出、正常导出及长期积压三种条件测量开销，再确定延迟预算。

## 用户在执行观测里可以核准什么

| 证据来源 | 页面可以下的结论 |
| --- | --- |
| 文件 API 的版本记录 | 核对同一文件的前后版本、文本 diff、大小与哈希。对敏感文件按策略仅保存允许的元数据。 |
| 工作区前后快照 | 某条或某批作业期间指定范围的净变化。短暂创建后又删除的文件可能未进入任一快照。外部文件变动影响执行时，展示实际命令或文件错误。 |
| 执行器 / 已授权运行时探针 | 记录指定尝试已确认的启动、退出码、输出或受支持的子进程事件。SSH 终端回放的可见范围与远端采集器不同。 |
| 网络出口 / 受管工具 | 出口能证明到某目的地的连接。受管 HTTP 或浏览器工具实际采集并按项目策略留存了相应字段时，可展示 URL、响应状态和允许保留的片段。 |

控制台默认展示用户任务、实际资源、耗时、变化和证据来源，工作区文件只读。展开后按 trace 查看阶段关系，按文件、操作或会话回查。生产设计按项目保存已脱敏的内容与大产物，trace 保存引用。控制台的超级管理员可直接查看各项目实际留存的文件差异和命令输出。SDK 按项目凭据查回本项目的记录。短时凭据、私钥和完整环境变量从采集字段中排除。整条会话的所有记录和内容统一保留 7 天，事件、标签、源码版本、日志、差异、回执、步骤键及交付文件在同一时刻过期。[LangSmith 的 thread 与 trace](https://docs.langchain.com/langsmith/observability-concepts) · [Langfuse 的会话视图](https://langfuse.com/docs/observability/features/sessions)

## 生产闭环的验收条件

离线演练可以逐项核对同一原请求、创建及命令回执、退出与删除的两次确认、来源水位和文件摘要。以下生产条件需要在真实服务、主机和独立故障域中验证。[演练与真机验收清单](execution-loop.md)

| 场景 | 可以核对的结果 |
| --- | --- |
| 两个请求同时抢最后一个槽位，或 SDK 重复提交 | 容量只预留一次，相同幂等提交可查询到同一操作。SDK、账本、租约与资源详情的归属一致。 |
| 先收到退出回执，随后收到乱序或重复的事件和迟到的 diff | 先能查询退出码，界面显示补传中。完成去重和连续水位校验后只出现一份 diff。 |
| 资源掉线，旧执行器稍后重连，或外部工具修改文件 | 待确认作业按原身份核对，旧租约不能释放新占用。命令和文件操作出现错误时返回实际结果与原因。 |
| 指标未知、过期，或某项采集能力未授权 | 页面对相应范围显示未知、采样年龄或未采集。缺少必需能力的调度请求带具体原因。 |
| 追踪存储暂时不可用，或证据暂存盘耗尽 | 可在执行账本查询已确认结果。恢复后可重放并核对，对不可恢复的缺口保留可查询记录。 |
| 四种 SDK 分别驱动同一受管容器和同一纯 SSH 目标 | 正常完成、传输断开、取消、资源释放和证据不足的含义一致。对其他后端再验证来宾权限、快照范围、冷启动和采集成本。 |

- [Harness 运行时：四语言终端、流式服务、持久卷、初始化与模板预热](runtime-sdk.md)
