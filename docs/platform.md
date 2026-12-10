# 执行平台

Server 在私有地址的 `/api/v1` 提供项目接口及超级管理员接口，根路径提供真实 Web 控制台。Runner 在执行网络内主动通过独立的双向 TLS 端口领取工作。服务端将客户端证书的 SHA-256 与登记的管理器匹配。节点的持久目录保存原生对象绑定、命令派发意图和待交付文件。每个登记身份只部署一个使用该持久目录的 Runner。

控制台以配置的固定账号密码登录，默认 `admin`／`admin123`。服务器验证密码并签发 12 小时的 HttpOnly Cookie 会话，浏览器不保存管理员机器 Token。有效会话可在正常升级后恢复，退出或凭据变更会使相应会话失效。项目 SDK 和 CLI 的 Bearer 身份独立校验。[登录与部署配置](../deploy/README.md)

## 从一次调用到行为记录

1. SDK 把项目凭据、业务会话、标签和幂等键交给 Server。控制面核对项目、管理器授权、已报告的能力和容量，在同一 PostgreSQL 事务中登记操作、预留和需派发的工作。相同项目与步骤键返回同一操作，载荷变化返回冲突。等待中的普通调用按工作区顺序放行，放行前复查授权与证据要求。
2. Runner 记录原始创建或派发意图。Docker 绑定 Engine 的容器 ID，Kubernetes 绑定实际 Pod UID，VM 绑定原生标识或 VMM 进程身份。取得原对象后还要等待来宾工具可接受命令。可复用工作区执行多条命令只持有一份实例预算。
3. 来宾工具按尝试 ID 保存受保护的命令请求和退出回执。Linux 普通命令在专门的监督进程下运行，非特权工作负载与监督状态目录分开。支持的 Linux Bash 会话保留实际进程、目录及显式环境变量。Windows 来宾通过 Job Object 汇总受管子进程。纯 SSH 使用独立连接器保存原通道信息。
4. 命令退出后固定声明的文件。Runner 将冻结字节和摘要暂存在独立于工作区的目录，Server 接受结果后可向 SDK 返回。后台工作分别交付 S3 产物、导出行为材料及建立索引。一次性环境按照原生删除回执归还容量。S3 或索引暂时离线时，客户端可以查询已持久化的命令结果。
5. 来源事件以操作、尝试、来源和序号定位。索引可去重重放，服务端检查连续水位和尾序号。已启用的 Linux 进程 socket 采样可以展示实际观察到的 IP 和端口，短连接可能缺失。文件快照观测工作区的净变化，后台命令重叠时用关联命令标明时间窗口。要求严格出口证据的请求仅可进入满足对应能力的管理器。
6. 会话内容统一保留七天。到期后清理数据库历史、对象存储及节点上对应尝试的证据材料。下线节点的清理任务保留至重新接入。运行中和等待中的会话受到保护，查询与下载均不续期。

过期业务会话 ID 再次用于新请求时，控制面在同一事务中清除旧链路的引用，再创建新一轮会话。后台清理尚未运行时，旧操作和文件也持续返回过期结果。同一项目内指向同一受控目录的多个连接共用工作区排队条件，前序结果未知时保留后续等待，直到核对完成或等待超时。未派发调用的声明文件随超时、取消或准入变化一并结算为失败。

环境保存 Runner 首次确认后端对象存在、首次完成来宾握手的两个独立时刻。各次命令共享这两个环境时间。命令期间的工作区变化记录采集方式，并保留同时运行的原生命令 ID。真实界面展示这份关联，便于核对重叠时间内的修改范围。

数据库、对象存储、各 Runner 的身份和持久卷独立配置。生产 Web 只能从真实 API 读取状态；项目、管理器、实例、模板、会话、SDK 接入及节点实测数据共享同一控制面。离线 Demo 的虚拟时钟、示例指标与故障开关属于浏览器演示。

## 四语言客户端

四语言客户端还提供目录、搜索、stat、二进制分段读写、条件写入、重命名、删除、权限、实例信息与指标、续租、生命周期回执和模板目录。暂停的实例可重新连接后显式恢复。后台 HTTP 服务可通过同一沙箱的受控接口调用并关联操作。详细的工具循环与实际边界见 [自研 Harness](harness.md)。


四种 SDK 使用同一提交和查询协议，并提供相应语言的时长与错误类型。Python 可从本仓库安装，Node.js 可用 `npm install ./sdks/node` 安装本地包，Go 使用仓库中的独立 module，Rust 使用 `sdks/rust` 的 crate。客户端都显式接收私有 API 根地址。常规命令直接返回 Execution，后台命令在原生启动确认后返回。元数据、原始命令 ID、输出文件句柄与释放回执见 [SDK 语义](sdk-surface.md)。

## 原生驱动和验证

| 执行环境 | 原生接口与验证 |
| --- | --- |
| Linux 工作站 | 指定授权根目录、受限系统身份和 Runner。验证真实进程、文件、工作目录与连接释放。 |
| Docker | Engine HTTP API，支持 Unix socket 或双向 TLS。用真实容器检验创建、原命令回执、文件交付、快照和删除。 |
| Kubernetes | 指定集群身份、命名空间和 guest 工具镜像。通过实际 Pod UID、节点位置和带 UID 前提的删除操作核对生命周期。 |
| gVisor、Kata | 使用配置的 Docker runtime 或 Kubernetes RuntimeClass。驱动测试校验生成的原生请求、回收条件及身份变化。部署在具有相应处理器的节点后，再执行真机验证。 |
| 已有 VM／SSH | OpenSSH 严格核验管理员配置的主机密钥或 CA。纯通道不能确认远端进程树，断线五轮超时后以明确的平台原因结案。安装来宾工具的目标可使用受管能力。 |
| Firecracker | 使用导入的 Linux 内核、根盘、jailer 和 vsock 来宾服务。测试使用模拟 VMM、真实 Unix socket 和独立进程检查创建、来宾就绪、身份变化和释放。真机验证需要 Linux KVM。 |
| Windows VM | 原生 libvirt/QEMU 或 Hyper-V，各自从只读基础盘制作实例磁盘。驱动测试替换宿主管理工具，验证原生身份、来宾握手、实例盘回收和基础盘保留。真机验证需对应宿主及预置 Windows 镜像。 |

Kubernetes 管理器可在原生配置中显式启用 `node_stats_proxy=true`，通过 API Server 的节点代理读取 kubelet `/stats/summary`，补充 CPU、内存与节点文件系统。凭据需有 `nodes/proxy` 的 `get` 权限；请求默认最多并发 2 个、整体限时 8 秒，可配置 `node_stats_concurrency`（1–4）。Resource Metrics API 仍可独立提供 CPU 与内存。指标源和权限不可用时保留空值并说明来源，不代入示例数据。

节点可用的 CPU、内存和磁盘写入带范围与采样时间的记录。Engine 身份与 Runner 宿主采样分别标记范围。实例详情按容器 cgroup、工作站或来宾 OS 展示实际 CPU 与内存，磁盘数据标明工作目录所在文件系统。缺少指标源的计数器保留为空。纯 SSH 的实例采样只表示未接入目标指标。网络 allowlist 由具备相应能力的后端落实；Kubernetes 可验证 Cilium DNS 策略。管理器故障时，调用保留原绑定和原因。

Kubernetes 分别在 Ready 且可调度的节点探测 gVisor、Kata。节点报告携带各自已验证的运行类型。显式指定节点需要匹配该节点的成功探针，自动选择时也通过节点亲和性限定到已验证节点。

管理器修改配置后，已终止实例的上传和过期材料清理继续携带原绑定版本。服务端核验当前 Runner 证书、原任务代次和原对象身份，完成原文件交付。活动实例的连接配置仍受原绑定约束。

## 开发与验收

仓库文本统一使用 LF 换行。迁移校验按 LF 计算，同时接受同一 SQL 的已有 CRLF 校验和，保留历史记录并跳过已应用的 DDL；实际 SQL 内容变化仍会拒绝启动，须追加迁移。

本机重型构建和 Docker 测试通过 `tests/resources.mjs` 共用开发资源组。组上限为 2 核、4 GiB、禁用 swap，Linux 数据盘读 40 MiB/s、写 20 MiB/s，读写各 1000 IOPS。Rust 构建容器为 1.5 核、3 GiB，Cargo 使用一个并行任务。依赖和编译缓存可复用，Cargo target 位于 Linux 卷。各全量验收串行执行。已安装 Demo 开发依赖时，可运行 `node tests/acceptance.mjs` 顺序完成构建、真实链路、故障、Helm、Web 和包验证，退出时清理本轮资源。

```sh
node tests/dev.mjs start
node tests/dev.mjs cargo test --workspace --locked
node tests/live.mjs up
node tests/live.mjs check
node tests/languages.mjs node go rust
node tests/hosts.mjs
node tests/images.mjs
node tests/kubernetes.mjs
node tests/browser.mjs live offline
node tests/live.mjs down
node tests/finish.mjs
```

`tests/recovery.py` 对隔离测试部署执行同键重试、索引离线、S3 离线、重启、并发等待、快照和项目隔离验证。运行时令 `PYTHONPATH` 指向仓库的 `sdks/python`。`tests/latency.py` 分别测量索引正常和暂停后的 SDK 墙钟耗时，以及回执可用到证据可查询之间的实际等待。 `tests/evidence_lifecycle.py` 验证真实 socket 目的地、七天读取截止和 SSH 五轮结案。`tests/workload_metrics.py` 对照真实容器限制检查 CPU、内存、磁盘测量范围，并核验纯 SSH 缺少采集器时的未知值。测试使用一次性凭据和独立资源，清理针对本轮拥有的容器、镜像、集群和命名空间。实际部署配置、凭据和运行日志不进入项目文档。

完整验收包含沙箱内的项目测试在修改前失败、修改后通过。tests/server_regressions.py 覆盖会话到期后复用、同一目录结果未知的阻塞、排队产物结算、逐节点运行时准入和旧版本文件交付。Kubernetes 验收通过实际 Helm Service 和项目密钥运行任务，升级后查回同一会话、原 Pod 与相同 SHA-256 的文件，并在 S3 暂停时验证执行入口仍可用。驱动模拟验收检查命令只启动一次、传输断开、Runner 重建和按原命令恢复。

需要构建 Windows 执行组件时，先启动受预算约束的开发容器，再运行 node tests/windows.mjs。交叉工具链、标准库和 Cargo 目标复用 Linux 缓存卷，生成的可执行文件保存到 artifacts/bin/windows-amd64。

SDK 资源覆盖在服务端按单个字段合并，源码导入与快照共享文件权限清单。真实接入页使用当前填写的私有地址执行验证，并默认保留可复用工作区。会话页使用后端的 events 渲染行为时间线。tests/defaults_sources.py 验证默认值、Git/工作树脚本和快照权限，四语言验收共同运行可执行 Git 来源用例。

tests/dispatch_lifecycle.py 通过真实 Server、Worker、PostgreSQL 和双向 TLS 验证首次派发前的停用／撤权、已领取任务的核对与交付、生命周期任务与回收的先后顺序，以及排队后 Metadata 的冻结和重领。这些控制面测试使用隔离的原生身份夹具；tests/dispatch_native.py 另外通过实际 SDK 和 Docker 验证被阻止的命令没有写入文件、排队命令保存正确 Metadata，以及快照取消后原容器实际删除。Go observation_test.go 使用本地 HTTP 服务覆盖响应头、响应体、轮询间隔的等待截止、显式取消、逐文件快照保留和原错误透传。

## Harness 运行时

流式 HTTP / WebSocket 数据入口、真实 Linux PTY、初始化、持久工作区和项目模板预热见 [运行时接口与私有部署](runtime-sdk.md)。数据网关当前使用单 server 副本；四语言 SDK 不自动重放交互输入或有副作用的 HTTP 请求。Kubernetes PVC 权限和独立工作负载域名需要由私有部署显式配置。
