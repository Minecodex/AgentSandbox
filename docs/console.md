# 控制台使用与服务端能力对照

[打开运行总览](demo/index.html#overview) · [平台设计](README.md)

控制台按管理器接入执行后端，按项目授权使用。管理器报告可执行的节点，项目的 SDK 调用生成沙箱实例和操作回执。节点监控、实例生命周期与执行证据各有自己的页面，可通过实际标识相互跳转。

[打开日常 SDK 工作区](demo/index.html#sdk?project=atlas-search) · [打开联合演练](demo/index.html#sdk?project=atlas-search&manager=mgr-core-docker&scenario=recovery&task=append&session=receipt-review) · [回执对账与证据范围](execution-loop.md) · [协议草案](contracts/execution.openapi.json)

## 从哪个页面开始

| 页面 | 可操作的内容 |
| --- | --- |
| [运行总览](demo/index.html#overview) | 汇总全平台已接入的管理器、就绪节点、在用沙箱、未齐全追踪与托管容量。利用率曲线可以选择单个节点和时间窗口。点击某类管理器的健康条，查看该类管理器或对应节点。 |
| [资源管理器](demo/index.html#managers) | 按分组、授权项目、类型和状态筛选管理器。可新建分组、接入管理器并验证连接和运行能力。详情中的「节点与容量」支持同步报告、采样、单节点趋势与历史，节点详情可按项目回查沙箱和操作。 |
| [项目列表](demo/index.html#projects) | 管理项目、配额、并发和 SDK 凭据。在「执行配置」选择多个获授权管理器、默认管理器和运行类型，设置镜像、CPU、内存、磁盘、租期、可选 SSH 默认目标，以及项目要求的证据。 |
| [沙箱实例](demo/index.html#instances) | 从镜像和规格、模板或快照创建，按项目接入 SSH 或本机环境，查看每个实例的来源、租期、节点、管理器和后端标识。托管实例按能力提供工作区、快照、出口、暂停／恢复、续租及终止。已有主机可断开再连接。 |
| [模板与快照](demo/index.html#templates) | 为项目保存公共启动配置，发布不可变版本，核对快照来源并恢复。未发布模板的项目也可直接按镜像创建。 |
| [执行观测](demo/index.html#traces) | 按操作、会话或需关注项检查。点会话进入该项目的行为时间线，展开查看每步的文件、输出和网络记录，或切回操作表。支持管理器、节点、会话标题、会话标签及调用标签筛选。操作详情优先展示 Agent 的动作、结果、耗时和直接证据。需要排查时展开「诊断详情」，可核对后端标识、来源水位和 Trace 关联。 |
| [SDK 接入](demo/index.html#sdk) | 默认复用工作区，也可选择一次性作业。选择项目、目标与任务后即可执行。可启动后台命令，按原命令 ID 查询状态、读取日志及中断；应用健康单独探测。支持创建/修改 metadata 与连续 Bash Shell 命令。高级选项提供父 Trace、标签、手工幂等键与故障演练，Go、Python、Rust、Node.js 示例跟随表单更新，前台直接返回 Execution，运行与观察时长集中在选项对象。 |

<a id="project-filters"></a>

## 私有 Server 地址与只读工作区

SDK 接入页的「连接与凭据」提供 Server URL 设置。地址填写私有服务的 API 根路径，例如 `http://192.168.10.20:8080/api/v1`，可使用内网 IP 或内部域名。地址用于连接配置，操作的项目身份继续取自项目凭据。管理器的实际内网端点在管理器连接页配置。地址修改同步到 Go、Python、Rust、Node.js 示例，离线 Demo 不会向填写地址发送请求。[私有 Server 配置预览](demo/previews/private-server.jpg)

实例工作区展示当前文件和已采集输出，文件内容只读。需要修改文件时由 Agent 通过 SDK 发起文件调用或命令。SDK 调度表单中的文件参数属于调用模拟。外部人工修改造成的命令失败或文件错误原样作为执行结果展示。[只读工作区预览](demo/previews/readonly-workspace.jpg)

## 各列表如何按项目筛选

控制台使用一个超级管理员身份，可以查看全部项目，包括已采集并允许留存的文件差异和命令输出。项目筛选用于缩小列表范围。SDK 请求由具体项目凭据标识，执行目标仍受管理器配置约束。项目选择位于该列表的筛选栏。比如在「沙箱实例」选 Agent Lab，再进入「模板与快照」，仍可以查全部项目的模板。当前筛选可以随链接分享，刷新会按链接还原。在同一浏览器标签页通过侧栏切换时，各主列表分别记住自己的项目选择。

| 界面 | 项目筛选的含义 |
| --- | --- |
| 项目、实例、模板和快照 | 项目目录按名称、负责人、状态或具体项目查询。实例、模板和快照按记录本身的归属过滤，每行显示项目名。同名模板的版本在各自项目内查询。 |
| 执行观测和 SDK 回执 | 按提交操作的项目过滤。会话按 `(project_id, session_id)` 分组，查看同一个会话 ID 时仍能区分它在不同项目中的操作和标签。SDK 回执的筛选独立于执行表单所选项目。 |
| 资源管理器与节点 | 管理器清单按哪些项目获得授权过滤。节点清单可按哪些项目曾在节点上使用实例过滤，节点详情可回查项目的操作。节点实测指标与物理预算属于该节点。 |
| 运行总览 | 「最近执行」和「需要处理」各有项目筛选。「需要处理」同时呈现项目执行异常与该项目获授权管理器的节点异常。顶部统计和容量使用全平台口径，容量只计入可预留资源的托管节点。 |

从全部项目创建实例、连接已有环境或发布模板时，在表单选择归属项目。从已筛选的列表操作时带入该项目。模板和快照启动、复用已有实例以及从操作记录下钻都沿用记录的真实归属。SDK 调度表单显示实际执行项目，切换执行项目会重新加载该项目的凭据和管理器。项目筛选只改变查询结果，派发仍需通过项目凭据和管理器授权。[实例清单预览](demo/previews/instances.jpg)

## 接入与调度

顶栏只提供语言和配色切换。「管理器分组」用于整理连接，首次打开管理器清单时可见全部分组。在清单选择 Lab 会缩小该表的范围，进入运行总览仍能看到 Core 和 Lab 的数据。项目可以同时使用两个分组中的管理器。Kubernetes 管理器自己的集群端点、命名空间和凭据记录在连接配置中。[管理器分组与实际集群](resource-managers.md#manager-groups)

新管理器保存后处于待验证状态。模拟验证成功会取得首份节点报告。管理器再次报告同一节点时更新其心跳和能力。更换端点、凭据或停用管理器会使先前验证失效。更换底层端点后，历史尝试仍保留当时的管理器代次和目标。Kubernetes 的基本容器、gVisor 和 Kata 分别参与准入。已有预热池引用适用于原生 Kubernetes 管理器。OpenSandbox 普通容器端点固定一种隔离配置。Windows/QEMU 最低规格和 Fast Sandbox 黄金模板固定规格会参与 SDK、实例和项目默认配置预检。[各类管理器的接入前提](resource-managers.md)

新项目默认没有管理器授权。SDK 表单提供「授权管理器」入口。保存后回到当前项目的 SDK 草稿，保留会话、任务、显式覆盖和标签，按最新项目授权、默认配置及有效凭据重新检查。执行配置中的默认值可以在一次 SDK 调用中覆盖，调用须落在该项目获准使用的管理器及其命名空间内。所选或默认管理器不可用、类型不符或容量不足时返回错误，不自动改用其他管理器。既有工作区始终沿用原绑定。托管节点的物理容量只计算一次，项目按自己持有的实例和作业计量。SSH 连接只占用作业并发，无法采集的远端 CPU、内存和磁盘显示未知。

<a id="sdk-labels"></a>

## SDK 标签与执行筛选

会话与单次调用各自接受 `labels` 数组，元素为字符串键值对。键在同一层唯一。两层可以使用相同键。下面是拟议 Python SDK 的调用示例。

```python
session = sdk.session("s-2048", labels=[
    {"key": "title", "value": "发布复查"},
    {"key": "team", "value": "search"},
])
box = await session.create_container()
execution = await box.commands.run(["python3", "tools/inspect_manifest.py"],
    opts=RunCommandOpts(labels=[{"key": "stage", "value": "inspect"}]))
await box.files.write_text("notes.md", "reviewed",
    opts=FileWriteOpts(labels=[{"key": "stage", "value": "edit"}]))
```

SDK 的「高级选项」内可打开「设置标签」编辑会话和调用各自的键值。Go、Python、Rust、Node.js 的示例同步变化。成功受理请求时保存会话当前标签，并为这次尝试冻结两层快照。省略会话标签沿用已保存值，显式传入数组替换该会话标签，空数组清空。调用标签只作用于本次，缺省为空。相同幂等请求补发沿用原操作，标签数组中的排列顺序不影响比较。

操作列表分别显示操作名称、会话 ID 和调用标签。会话始终由项目及会话 ID 标识；显示标题采用会话标签的 `title`，缺少或为空时显示 ID。同名会话按项目和 ID 分别进入各自的时间线，调用标签里的 `title` 只作为调用标签。会话标题筛选按当前显示标题做子串匹配；两层标签各自按键和值精确匹配，不同条件同时成立才显示，更换同一层同一键的值会替换旧筛选。会话筛选使用当前元数据，操作详情可核对提交时的快照。

## SDK 返回值与选项

普通前台命令与 Shell 调用直接返回 Execution，`id` 是原命令 ID，`operation_id` 关联平台追踪。非零退出正常返回结果，SDK 返回值展开后可查看错误来源；SSH 策略退出 1 保留远端结果未知。一次性作业以 `run_once()` 隐藏创建与回收，普通示例只执行所选动作。`Execution.outputs` 逐文件查询、等待和下载，某项失败不阻断其他可用文件。运行、队列和客户端上限在 RunCommandOpts 中分别设置，客户端上限不改变远端命令。可复用示例可查看 close、kill、destroy 及释放回执的注释说明。[完整 SDK 表面](sdk-surface.md)

## 在 SDK 中构建并领取结果

在「SDK 接入」选择「从源码构建 ZIP」，可以查看要冻结的工作树、基线与选入的未跟踪文件。选择固定提交时显示完整 commit；本机或 SSH 在已有目录中工作时显示实际目标目录。复用既有沙箱沿用原来源。示例使用模拟目录和仓库，四种 SDK 代码随选择更新。[试用一次性构建](demo/index.html#sdk?project=atlas-search&workflow=source-build&lifetime=job)

「交付文件」可添加相对路径并勾选必需项。操作详情的「交付产物」提供每项交付状态、大小、SHA-256 和下载入口。可将 `dist/absent.zip` 设为额外的必需文件，观察退出 0 与必需产物缺失同时出现，再下载实际生成的 `dist/app.zip`。[来源和交付规则](source-and-delivery.md)

「停止本次等待」只结束客户端观察。运行时限和工作区排队上限在 SDK 分别填写。纯 SSH 断线后可让模拟时钟推进到下一次核对时刻，也可选择在哪一轮送达原回执。五轮超时时，首屏显示「退出 1 · SSH 5 次重试超时（平台判定）」，详情列出每次发起、截止与结果，还会显示远端退出码未知。[SSH 回执演练](demo/index.html#sdk?project=atlas-search&manager=mgr-core-ssh&mode=attach&runtime=ssh&scenario=disconnect)

## 在后台命令运行时继续调用

打开[后台命令示例](demo/index.html#sdk?project=atlas-search&workflow=background-command)，保留可复用工作区。启动确认返回原命令 ID，原操作保持运行。HTTP 应用健康独立显示，不阻止后台启动返回。

在同一工作区执行普通探测，SDK 带入原实例和业务会话，生成独立命令。服务占一个项目并发槽，探测另占一个槽，实例的物理资源只预留一次。端口或路径错误会显示探测失败。通过原命令 ID 请求中断，取得原进程树退出回执后显示最终结果。实例详情可关联此工作区的后台操作。

会话时间线保留服务和后续操作的重叠。文件 API 显示本次提交的版本；并行期间的 Shell 差异说明其覆盖的工作区时间段，不能归为某条命令独有的写入。服务的输出交付在停止或实际结束后核验。[完整规则与生产边界](background-services.md)

## Metadata 与独立 Shell 会话

实例详情提供 metadata 映射及合并编辑，实例列表按元数据键值过滤。它描述整个沙箱，与业务会话标签、调用标签分开。实例上的当前值更新后，历史操作仍显示执行时的快照。SDK 的可选 Metadata 修改示例以注释显示，默认关闭，一次性作业隐藏该入口，模拟提交保留原始参数。

在支持驻留 Bash 的目标上创建独立 Shell 会话，然后从 SDK 选择原 Shell 连续执行 `export`、`cd`、`echo` 和 `pwd` 演示。工作目录和显式变量在该 Shell 内保留。删除会话或实例到期会使原 Shell 失效；普通命令和其他 Shell 不继承其环境。Windows 与仅 SSH 命令通道显示不支持。[命令、Metadata 与 Shell 说明](commands-and-sessions.md)

## 查看留存时间与存储预算

同一会话的操作、Span、事件、源码版本、日志、差异、标签、步骤键与完整交付文件共用一个 7 天到期时刻。新请求或真实状态推进可更新整个会话的时刻，查询和下载保持原时刻。到期后原操作及其下载链接显示「记录不存在或已超过 7 天留存期」。

项目设置可调整产物总存储与单文件上限，显示已用、运行中预留及剩余预算。普通输出和可选差异预览有独立的采集上限。预览被截断时会标出实际大小和可见范围，完整产物单独计量。[留存与容量细则](retention-and-storage.md)

## 在会话时间线上调查一次调用

从「执行观测 → 会话」打开一个标题。顶部汇总涉及的工作区、观测到的文件变更和失败步骤。不同工作区的同名路径分别统计。时间重叠的操作分别展示，时间线可以展开已收到的文件差异、命令输出和出口决策，也可以继续打开该操作的诊断。[体验预置会话](demo/index.html#traces?tab=timeline&project=atlas-search&session=sess-7cf2a0) · [时间线预览](demo/previews/session-timeline.jpg)

等待工作区的条目显示阻塞它的操作、截止时间及取消入口。放行后仍是原操作号，等待时长和执行时长分开呈现。超时、排队取消、前序命令终态未知及准入拒绝均可追索。服务端拒绝带请求号和原因，失败统计区分已取得远端失败回执的操作与 SSH 五轮超时的平台判定。SDK 尚未发出的本地预检只显示在调用表单。

SDK 接入页常规查回使用项目、原沙箱 ID 和命令 ID，后台日志可携带字节游标。平台步骤键和业务会话候选属于高级诊断，缺少原命令 ID 不会触发重新执行。对服务端准入原因有疑问时，可在调度预检中显式发送请求给平台核对，查看平台最终给出的回执。核对时若条件已经满足，界面提示可重新派发，核对动作本身只返回预检结果。[重新连接与高级诊断](execution-loop.md#step-recovery) · [查回界面预览](demo/previews/step-recovery.jpg)

## 弹框与列表布局

桌面表单弹框最大宽度为 960 CSS 像素。窄屏长表单可滚动正文，标题和底部操作仍可触达。标签在小屏可横向浏览或用方向键切换。[项目执行配置](demo/previews/execution-settings.jpg) · [接入已有环境](demo/previews/attach.jpg)

## 可核对的流程

**同一工作区里的多次操作。** 在 SDK 接入选择「可复用工作区」。依次执行读取清单、编辑 `notes.md`、运行工作区测试，操作详情中的「在此沙箱继续」会带回同一实例和会话。每次新调用都有独立的操作号和自动幂等键。重试原请求会取回原回执。要另开环境，点「新建另一个工作区」。一次性任务可改选「一次性作业」。

**先看 Agent 行为。** 打开操作详情就能看到动作、目标、执行结果与耗时。文件动作展示经校验的差异，网络动作展示已观察的目标与放行或拒绝，命令展示采集到的输出。缺回执、可恢复的投递和已知采集缺口会给出不同说明。调度与回收回执、原始事件、幂等键、各来源的交付水位和父子 Trace 收在「诊断详情」。[文件操作预览](demo/previews/trace.jpg)

**项目证据要求。** 普通项目默认尽量采集文件差异和出口目的地。采集源未安装或本次不可用时，允许调用并在详情中标明受影响的来源。超级管理员可在项目的执行配置中勾选必需证据，SDK 可对本次调用追加要求。项目强制项在 SDK 中锁定。未采集的文件或网络来源在对应页签显示「缺少证据」。与该来源无关的任务沿用正常计数。[证据状态和准入](execution-loop.md#evidence-policy)

**执行回执与证据补传。** 在 SDK 的「高级选项」点击「载入 Docker 闭环演练」，表单会切换到一次性作业并选好故障场景。使用同一幂等键找回原对象，检查原命令与标记数；等作业退出、模拟后端删除后，分别核对释放与恢复索引。可在同一标签页刷新，或用原请求载入重试。在操作详情展开「诊断详情」可查看同项目父子 Trace、来源水位和独立模拟后端记录。[逐步演练](execution-loop.md)

**项目配置与访问凭据。** 新建项目后，在「执行配置」授权某个 Docker 或 Kubernetes 管理器。在 SDK 接入页直接请求镜像、规格与租期。设置超过项目配额的请求会看到具体拒绝原因。吊销项目的有效凭据会阻止新调用，签发新引用后恢复。凭据输入框使用引用。

**从模板到实际文件。** 从 `python-workbench` 某个版本创建实例，在「SDK 接入」选中该项目的实例，模拟文件 API 写入 `notes.md`。任务回执和 SHA-256 校验后的差异可以分别查看。在实例内保存快照，恢复为新实例后核对原文本。模板后来发布新版本，已有实例及快照仍指向创建时的版本。有显式来源的工作区快照可保留样例源文件的实际内容，模板示例也可用 `fixtures/manifest.json` 和 `notes.md` 核验冻结与还原。

**策略和租约。** 新环境默认继承目标网络。在空闲实例的「网络与端口」明确选择「拒绝出站」并保存，再通过 SDK 发起「检查依赖端点」。记录中能看到出口拒绝、失败终态与输出；声明的端口只显示保留域名上的示例地址。暂停和快照要求空闲，续租按原能力和授权校验。显式终止允许忙碌实例：先取消其未派发队列并阻止新调用，再请求中断所有会话的原受管命令，等待必要文件固定和原后端释放确认。详情单列受理与确认时间、待处理原因和只读查询入口，确认前保留容量。自然到期也阻止新提交并排空；已有普通前台调用保留等待结果的规则，后台和残留子进程请求停止。[释放回执](environment-release.md)

## 本 Demo 的能力配置

| 场景 | 执行和预留规则 |
| --- | --- |
| 新建作业型环境 | 托管环境提交时预留相应节点容量，退出确认释放并发槽，删除回执确认后归还物理预留。已有主机只记录作业并发和连接。纯 SSH 回执中断时进入最多五轮核对，第五轮仍超时则以平台退出码 1 结案并释放占用。 |
| 默认 SDK 工作区 | 首次使用创建或接入一个可复用句柄。之后按沙箱 ID 在原工作区提交，直至终止、断开或租期到期。同一会话可以显式打开多个工作区。 |
| 连接常驻实例 | 实例只预留一次预算。顺序提交的作业复用预留和工作区；同一工作区有前台调用或尚未取得原生启动确认时按提交顺序有界等待，默认 30 秒。已确认启动的后台命令允许后续命令执行，继续占用自己的项目并发槽。上一步终态未知时显示阻塞原因。确认作业退出只释放这次作业槽，实例可继续使用。 |
| 暂停和恢复 | Docker 冻结工作负载、保留预算。Firecracker 的模拟检查点保留磁盘预留，恢复时重新核对 CPU、内存和项目配额。其余样例配置关闭此能力。 |
| 工作区快照 | Docker、Firecracker 和 Kubernetes 样例启用工作区快照。恢复会创建新 ID、按当时配置重新选址，继承已保存文本。其他配置明确显示能力限制。 |
| 资源指标与网络记录 | 纯 SSH 主机的 CPU、内存和磁盘缺少采样时显示未知。带执行器的 SSH 主机可展示指标，文件与网络采集能力另外判断。出口记录只证明连接或拒绝的目标，HTTP 正文未采集。 |

上述规则是本原型提供的模拟语义。真实部署需在执行器握手时确认能力，并由服务端验证项目身份、配额、租约和网络配置。页面中的模板发布、端口地址、磁盘快照和 SDK 都使用浏览器内的数据模型。

<a id="upstream-workflow"></a>

## 对照的上游服务端

**执行流程接近现有项目。** 调用方描述环境，控制面向选定后端申请实例，按实例执行操作，再用实例标识查询和回收。列表把状态或元数据作为查询条件。各上游的租户范围、创建参数和选址方式不同。

| 对照对象 | 官方接口或架构 | 对本平台的含义 |
| --- | --- | --- |
| OpenSandbox 1.2.1 | 支持按镜像创建、从快照恢复或使用已有 Pool。列表接受生命周期状态、元数据和分页。Kubernetes 多租户配置按 API Key 确定租户命名空间和可见对象。[创建与查询](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/specs/sandbox-lifecycle.yml#L583-L656) · [租户作用域](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/guides/multi-tenancy.md) | 镜像与规格可以在调用时决定。超级管理员可跨项目筛选，SDK 使用项目凭据。 |
| CubeSandbox v0.8.0 | 开发者从就绪模板请求沙箱，CubeMaster 按容量选择宿主，Cubelet 执行。v2 实例列表可按元数据和状态查询，并用游标分页。[模板创建示例](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/guide/quickstart.md) · [调度架构](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/architecture/overview.md) · [列表接口](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/openapi.yml#L1142-L1185) | 节点由基础设施管理，项目创建实例时可以交给后端选址。模板型沙箱是我们支持的一种创建方式。 |
| Daytona 公开 v2 客户端 | 创建沙箱可指定区域，平台在区域容量内选址。客户端的 `list` 提供分页，`search` 支持状态、区域及标签等条件。当前对照依据是公开客户端和产品文档，旧核心仓库已归档。[区域选址](https://www.daytona.io/docs/regions/) · [客户端查询](https://github.com/daytona/clients/blob/83d89c4dac98752025b6b5bccc30c3e0a2fd929e/sdk-typescript/README.md) · [旧仓库状态](https://github.com/daytonaio/daytona) | 列表过滤、执行所用凭据和底层放置位置是可独立展示的信息。 |

本 Demo 将多个管理器、项目授权、已有 SSH 或本机环境接入，以及项目—会话—操作—后端实例之间的追踪放在同一工作区。将项目选择放进每个列表，是针对跨项目运维与审计的界面设计。上述资料能够验证服务端和 SDK 的工作流，筛选器的屏幕位置由各产品决定。


| 上游公开的能力 | 本控制台采用的设计 |
| --- | --- |
| OpenSandbox 1.2.1 将创建、查询、续期、删除、暂停／恢复、快照和端口解析放在生命周期服务，命令、文件、终端和代码执行由沙箱内的执行服务提供。 | 分开呈现节点、实例和操作。端点属于实例，输出和证据属于操作，详情保存各自的 ID。[生命周期规范](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/specs/sandbox-lifecycle.yml) · [执行服务](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/architecture/data-plane/execd.md) |
| OpenSandbox 的模板管理依赖 Kubernetes Fast Sandbox。不同运行时对快照、出口策略与 Credential Vault 的支持范围不同；其开发者控制台另有端点和诊断入口。 | 模板版本与实例绑定，管理动作按执行方案和实例状态开放。项目、配额、四语言接入及跨后端证据是本平台的设计。[兼容矩阵](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/api/implementation-compatibility.md) · [开发者控制台](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/guides/developer-console.md) |
| TencentCloud CubeSandbox v0.8.0 的 Dashboard 含集群概览、宿主节点、沙箱、模板、网络、观测、API Key、组件仓库及版本矩阵。Server 有实例日志、端口、TTL 和快照等路由。 | 按管理器查询自动上报的节点，实例有独立生命周期、租约、网络和工作区，项目凭据状态参与模拟 SDK 准入。上游的组件仓库、模板商店和 AgentHub 可查阅原版指南。[官方控制台](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/zh/guide/webui.md) · [CubeAPI 路由](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/CubeAPI/src/routes.rs) |
| CubeSandbox 区分宿主侧和来宾工作负载的计量范围，以及文件系统快照与包含内存的快照。 | 利用率按所选节点和采样时间展示。容量汇总使用托管节点报告的独立预算。Demo 展示工作区恢复，完整 VM 的内存恢复、终端服务和真正的设备采集属于后端接入工作。[资源指标](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/guide/resource-metrics.md) · [快照与回滚](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/guide/snapshot-rollback-clone.md) |

对接真实 Server 时，还需要确定模板构建日志、持久卷、终端会话和端点代理的采集与保留范围。管理器、节点和操作列表在 Demo 中本地筛选、分页。生产服务按调用方的项目凭据或超级管理员会话执行查询和聚合。CubeSandbox 与 OpenSandbox 分别公开了可核对的接口定义。[CubeSandbox OpenAPI](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/openapi.yml) · [OpenSandbox 接口目录](https://github.com/opensandbox-group/OpenSandbox/tree/release-1.2.1/specs)
