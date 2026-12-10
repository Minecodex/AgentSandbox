# 项目授权、节点发现与管理器接入

管理器代表一个可验证的执行端点或执行器。平台的超级管理员配置连接一次，项目在「执行配置」获得管理器使用权，然后在自己的代码中决定运行镜像、规格和租期。演示使用合成的发现报告和回执。[管理器清单](demo/index.html#managers) · [项目执行配置](demo/index.html#projects/atlas-search?action=execution)

<a id="manager-groups"></a>

## 管理器分组与实际集群

示例中的 `Core cluster` 和 `Lab cluster` 是用于整理管理器的两个分组。存储模型中的 `Cluster` 只有 ID 和名称，每个管理器保存一个 `clusterId`，历史放置记录也保存当时的分组 ID。管理器清单可以按组过滤。运行总览直接统计平台可见的全部管理器、节点和作业。

分组本身不提供自动故障切换。实际接到哪里由管理器配置决定。一个 Kubernetes 管理器保存 API Server、身份引用和命名空间；同一分组还可以包含 Docker Engine、SSH 连接器或工作站执行器。项目通过 `managerIds` 获得使用权，SDK 在项目已获授权的管理器中选择运行类型，受管节点报告可用容量。将来若需要按地域设置独立容量、跨执行站点选址或故障切换，再为这些职责定义部署边界。

正式控制台通过 `/admin/manager-groups` 创建和列出分组。管理器的 `group_id` 可为空，单独修改分组不会触发重新验证；省略该字段会保留已有归属。

## 私有化部署的网络地址

SDK 配置私有 Server 的完整 API 根地址，可使用内网 IP 或内部域名。管理员为每个管理器提供 Docker Engine、Kubernetes API Server、SSH 连接器或执行器的实际可达端点，配合该私有网络的身份与路由。SDK 的 Server 地址与管理器的后端地址分别显示和配置，项目凭据决定调用归属。当前 Demo 只更新示例和本地连接设置。[SDK 连接与凭据](demo/index.html#sdk?project=atlas-search&tab=connection)

## 谁配置什么

| 对象 | 配置、发现和使用方式 |
| --- | --- |
| 管理器 | 管理员设置管理器类型、端点、凭据引用与允许的范围，例如一个 Docker Engine 或一个限定命名空间的 Kubernetes 连接。保存配置代次、验证状态、已验证运行类型。 |
| 节点与容量 | 管理器或执行器自动上报节点身份、运行能力、容量与心跳。在管理器详情查看或刷新报告。CPU、内存、磁盘注明范围与采样时刻。多个隔离运行时可使用同一物理节点并共享其容量账本。 |
| 项目执行配置 | 明确授予管理器使用权，维护默认运行类型、规格、租期与可选的 SSH 主机。项目代码可覆盖默认运行参数，并可提高本次证据要求。SDK 身份、管理器授权、必需采集能力、项目配额与并发在派发前统一校验。 |
| 沙箱实例 | 创建托管实例时保存平台 ID、后端标识、实际节点及管理器。接入已有环境时生成项目自己的连接句柄，记录 SSH 主机或本机 Runner。断开该句柄可释放连接。 |
| 操作与追踪 | 项目、会话与操作通过实例关联到当时的管理器代次和节点。即使项目后来撤销该管理器授权，原操作仍可按项目核对。 |

默认的 SDK 工作区在首次使用时创建或接入，后续操作复用该工作区的管理器和节点。同一工作区的普通命令按照到达顺序有界等待，只有放行执行的调用占用并发槽。每个活后台命令另占一个项目执行槽，原生启动确认后允许同一工作区的普通命令继续执行，应用健康单独判断。同一托管实例只使用一份物理预留。等待期间的项目凭据、管理器能力或工作区状态发生变化时，放行前重新校验。一次性托管作业则持有独立的短期预留。选定或默认管理器不可用、能力不符或容量不足时直接返回本次错误，由调用方明确选择新请求；没有默认管理器时要求明确选择。既有实例、服务和回执查询不自动更换管理器。未授权项目可从 SDK 直接打开执行配置，返回时重新校验当前授权与凭据。[工作区与单次调用](execution-loop.md)

首次领取任务是最后一次准入边界。排队放行后、Runner 尚未领取期间，停用管理器或项目、撤销项目授权或原凭据仍会阻止新命令；操作以 `blocked` 结案，声明文件记录 `admission_changed`。尚未领取的创建任务也不会分配后端对象。已被领取的原任务可能已经产生外部效果，仍允许按原身份核对结果、停止、释放以及交付文件；停用不等于取消在途任务。重新启用不会重放已经阻止的调用，需要调用方明确提交新请求。

两个项目可以共用一个管理器和同一份物理容量。假设节点还剩 2 vCPU，申请 4 vCPU 的作业即使有项目配额也需等待或另行选址。Kubernetes 在真实部署中决定 Pod 最终节点，平台使用提供方回报的位置。自管 Firecracker 节点则需持续上报心跳和可用容量。生产环境若通过两个端点看到同一物理节点，要使用提供方的稳定节点标识去重或隔离容量预算。

## 每类管理器应验证什么

下表的字段和准入检查是本平台建议。驱动接口、运行时和宿主前提对应各行的官方资料。

| 环境与底层管理器 | 连接和调度所需的信息 | 可调度前的验证 |
| --- | --- | --- |
| 本机 Shell · 工作站执行器 | 工作站 ID、执行器身份、OS／架构、工作目录、文件和出站策略 | 执行器从实际工作站登记并握手；验证策略在该操作系统上可用、目录可访问、测试命令有回执。展示工作站心跳。若要求进程树终止或文件差异，分别探测这两项能力。[Anthropic srt](https://github.com/anthropics/sandbox-runtime) |
| Docker · Docker Engine | 管理器所处机器、Unix socket，或远程 Engine 的 HTTPS 地址、受信 CA 与客户端证书／密钥引用 | 通过实际使用的端点完成 API 握手和版本协商，读取引擎身份、OS、可用 OCI runtime，再验证平台所需的创建、执行及回收权限。本地 socket 解析在管理器机器上；远程 TLS 连接还需验证对端和客户端身份。挂载路径按 daemon 所在主机解释。[Engine API](https://docs.docker.com/reference/api/engine/) · [Docker 安全连接](https://docs.docker.com/engine/security/protect-access/) · [OpenSandbox 配置](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/server/configuration.md) |
| Kubernetes · API Server | 集群标识、API Server／CA、命名空间、所用工作负载资源；集群外填写 kubeconfig 引用和 context，集群内使用 ServiceAccount | 用指定身份探测 API 和命名空间权限。按选定实现检查 Pod 或对应 CRD 的创建、观察和删除权限；服务端若使用 Service、PVC 或 `pods/exec`，再检查对应权限。核对节点可调度性与一次样例工作负载的实际就绪、回收。Pod 的最终节点由集群报告。[kubeconfig](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/) · [集群内身份](https://kubernetes.io/docs/tasks/run-application/access-api-from-pod/) · [RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/) |
| gVisor／Kata · Docker 或 Kubernetes 管理器 | 关联的 Engine 或集群、期望的隔离方案；Docker 侧填已注册 OCI runtime，Kubernetes 侧填 RuntimeClass 和适用节点范围 | 在实际候选节点校验 handler，并以目标方案启动探针。gVisor 的 `systrap` 和 `kvm` 有不同宿主要求；Kata 还需节点支持所配虚拟化后端。RuntimeClass 对象存在只是声明，节点配置和测试工作负载的反馈决定实际可用性。[RuntimeClass](https://kubernetes.io/docs/concepts/containers/runtime-class/) · [gVisor 平台](https://gvisor.dev/docs/architecture_guide/platforms/) · [OpenSandbox 安全运行时](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/guides/secure-container.md) |
| Firecracker MicroVM · Linux 节点执行器 | 节点身份、KVM、VMM 版本、来宾内核与根盘／模板、网络方式、来宾执行器版本 | 节点验证对 `/dev/kvm` 的访问、模板和启动资源；使用 TAP 时验证网络设备。启动测试 VM 并分别记录 VMM 就绪、来宾执行器就绪和回收结果。OpenSandbox Fast Sandbox 在 Kubernetes 节点上运行 runtime-agent，先探测 KVM/TUN、cgroup v2 等条件，再给节点标记就绪。[Firecracker 入门](https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md) · [Fast Sandbox 节点准入](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/architecture/fast-sandbox/firecracker.md) |
| Windows VM · QEMU/KVM 或 Hyper-V 管理器 | 虚拟化提供方、宿主身份、Windows 镜像／虚拟磁盘、网络和来宾执行器。已有 Windows 机器也可以采用下行 SSH 接入 | Linux QEMU/KVM 方案核验 KVM、来宾磁盘和网络；OpenSandbox 的 Windows profile 使用 Linux 容器内的 QEMU/KVM。另一条设计路径是在支持 Hyper-V 的 Windows 主机上核对角色、管理权限、VHDX 和所需虚拟交换机。两条路径都需要单独确认 Windows 来宾可接命令，界面应分别显示宿主和来宾状态。[OpenSandbox Windows profile](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/docs/guides/windows-sandbox.md) · [Hyper-V 主机条件](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/host-hardware-requirements) · [Hyper-V 建机](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/get-started/create-a-virtual-machine-in-hyper-v) |
| 用户已有机器 · SSH 连接器 | 项目调用中的域名／IP、端口、连接器的远端账号、主机密钥指纹或受信主机 CA、客户端凭据引用、是否有驻留执行器 | 验证主机身份和账号认证，分别探测命令通道、SFTP、可选指标查询和执行器。命令连通可建立基础作业通道。没有指标来源时显示未知；获得 CPU 样本也不能推定文件差异或网络采集已启用。平台只清理由它持有的会话与作业。[OpenSSH 主机身份](https://man.openbsd.org/ssh_config#StrictHostKeyChecking) · [Teleport 无驻留接入](https://goteleport.com/docs/enroll-resources/server-access/openssh/openssh-agentless/) |

## 原生启动配置

管理员登记管理器证书指纹，Runner 使用双向 TLS 报告实际能力。Docker Engine 与 Kubernetes 各自验证已配置的 gVisor／Kata 处理器。自有 Firecracker 与 Windows 驱动按导入镜像、宿主容量和来宾握手决定可用性。当前管理器配置代次与原尝试关联。[安装与节点配置](../deploy/README.md)

## 源码、文件交付与运行时限的能力

工作树副本与固定 Git 提交需要能把相应字节放入目标工作区。远程 Docker、Kubernetes、MicroVM 和 Windows VM 可通过已验证的文件传输通道接收副本。SDK 主机的目录不会自动成为远端宿主的挂载点。就地执行只面向显式指定的工作站或 SSH 目标目录。[源码种类与基线](source-and-delivery.md)

必需产物要求执行器能打开工作区文件并在环境回收前把它们移交到独立暂存。纯 SSH 样例只有命令通道，文件传输能力与命令执行能力分开判断。可靠的运行时限还需要已绑定的后端命令 ID、请求取消及核验原进程退出的能力。仅 SSH 的原通道断开后，连接器最多五次查回原回执；五轮都超时时给 SDK 返回平台退出码 1 和原因，不能据此推断远端已停。[四类时限与 SSH 结案](execution-loop.md#execution-supervision)

## 后台服务与网络能力

后台服务要求执行器能保存稳定的原服务与命令身份，验证工作区内指定端口和路径，托管进程树，并核对停止回执。创建工作区、命令通道可用和后台服务可用分别判断。仅有 SSH 命令通道时返回后台服务不支持；带驻留执行器的现有 VM 可按握手的实际能力开放。

新环境网络默认继承目标配置。显式 allowlist 或 deny 要求适配器具备强制能力。网络出口采集器只提供观察证据，不能替代网络隔离。可复用工作区和一次性作业采用相同默认值，调用继承保留实例及项目已有明确限制。[服务生命周期与策略](background-services.md)

## 验证结果如何进入界面

管理器详情应保存每项验证的**结论、验证时间、配置代次和原因**，并分别呈现身份连接、控制权限、运行时、执行回执及可选观测能力。新管理器保存后处于待验证，关键检查成功后才允许接单。更换端点或凭据时重新验证新配置；旧代次的迟到结果只能补充原记录。管理器详情和 SDK 预检展示相应失败原因。逐项记录能否执行命令、能否写文件、能否生成文件差异，以及能否观测出口。项目和调用声明的必需证据取并集，在派发前检查。普通项目可在可选采集器缺失时执行，详情用「未接入」或「暂不可用」说明缺失缘由。管理器报告重新采集后只影响后续调用，历史证据保留当时的范围。[证据范围与状态](execution-loop.md#evidence-policy)

监控区按资源范围标注 CPU 分母、内存来源和磁盘卷。CubeSandbox 的 `host_sandbox` 与 `guest_workload` 分别来自宿主和来宾 cgroup，后台采集并缓存，可按新鲜度淘汰；这两类数值分别展示。SSH 连接健康与指标是否可采分开维护。Kubernetes 的 Resource Metrics API 提供 CPU 和内存，磁盘或卷用量另需有权限的指标源。[CubeSandbox 资源计量](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/guide/resource-metrics.md) · [Kubernetes 资源指标](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/)

OpenSandbox 1.2.1 的顶层后端是 Docker 和 Kubernetes。其模板型 Firecracker 运行路径在 Kubernetes 模式下委托 Fast Sandbox。CubeSandbox v0.8.0 则由 CubeAPI 接收请求、CubeMaster 选址、Cubelet 按节点执行，经过 CubeShim 驱动基于 RustVMM 与 KVM 的 **CubeHypervisor**。可借鉴它的控制面与节点分工。本平台在这些后端之上按项目授权管理器，提供统一的创建、接入和追踪视图。[OpenSandbox 服务端工厂](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/server/opensandbox_server/services/factory.py) · [CubeSandbox v0.8.0 架构](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/architecture/overview.md)

OpenSandbox 常规创建请求支持从镜像启动，选择预建 Pod 时可传 `extensions.poolRef`。Demo 在原生 Kubernetes 管理器提供已有预热池引用。CubeSandbox 的计算服务启动后自动注册节点，CubeMaster 选址，项目从模板请求沙箱。二者均可作为区分节点运维与开发者创建流程的参考。[OpenSandbox 创建协议](https://github.com/opensandbox-group/OpenSandbox/blob/release-1.2.1/specs/sandbox-lifecycle.yml#L639-L674) · [CubeSandbox 节点注册](https://github.com/TencentCloud/CubeSandbox/blob/v0.8.0/docs/guide/node-operations.md#L38-L46)

已终止实例可能仍有文件上传或留存清理任务。这些任务继续按原实例绑定版本和当前已认证的 Runner 身份完成。修改管理器配置后，已承诺的文件仍使用原操作、原字节和原摘要交付。Kubernetes 的 gVisor、Kata 能力逐节点探测，指定节点和自动调度均核对该节点的运行时证明。

## Kubernetes 节点指标

原生配置 `node_stats_proxy=true` 使用 API Server 节点代理读取 kubelet summary，补齐节点文件系统以及 Resource Metrics API 缺失时的 CPU/内存。管理器身份需要集群级 `nodes/proxy` 的 `get`，不需要写节点或扩展工作负载的权限。`node_stats_concurrency` 默认 2、范围 1–4，单轮收集限时 8 秒。样本记录 Resource Metrics、kubelet 与未知来源；节点磁盘表示 node filesystem，不能代替某个 PVC 的用量。关闭或缺少权限时保留缺失值。此能力需管理员显式配置。
