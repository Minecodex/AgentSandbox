# 私有部署

控制面、Web、后台协调器部署在 Kubernetes。Runner 部署在可以访问所选后端的节点。四种 SDK 只需访问私有 API 地址。项目密钥使用 Bearer 鉴权，Runner 使用独立监听器和双向 TLS。

## 安装与访问

构建根目录 Cargo 工作区中的 `agentsandboxctl`。安装机准备 Helm 3、kubectl 和可访问目标集群的 kubeconfig。运行证书签发命令时还需要 OpenSSL。将 `deploy/install.example.yaml` 复制到同级新文件，在配置中明确指定目标 context、namespace 和 Chart 路径。把服务镜像和来宾工具镜像构建后导入集群或推送到自己的私有镜像仓库，通过 Helm values 设置镜像地址和标签。

```sh
agentsandboxctl --config deploy/install.yaml preflight
agentsandboxctl --config deploy/install.yaml plan
agentsandboxctl --config deploy/install.yaml install
agentsandboxctl --config deploy/install.yaml status
agentsandboxctl --config deploy/install.yaml verify
```

默认 Service 是 ClusterIP。通过私有 HTTPS Ingress 或受信网关转发公开 API 端口 8080 与 Web。Runner 端口 8443 使用 TCP 透传，证书的 DNS 名称必须包含 Runner 实际使用的内网域名，可在 `service.runnerDnsNames` 设置。集群内默认名称是 `<release>-api.<namespace>.svc`。本地查看可使用 kubectl port-forward 到 8080，浏览器访问根路径，SDK 使用同源的 `/api/v1`。控制台默认以用户名 `admin`、密码 `admin123` 登录；在项目列表为应用签发单独的项目密钥。

Helm 的 `admin.username`、`admin.password` 配置固定管理员账号。Server 也支持 `ASB_ADMIN_USERNAME`、`ASB_ADMIN_PASSWORD` 及相应的 `_FILE`；密码至少 8 个字符。调整配置并通过 `ctl upgrade` 更新后，新账号配置生效，旧配置签发的浏览器会话失效。默认会话持续 12 小时，登录记录保存在 PostgreSQL，正常重启与升级继续使用有效会话。密码验证采用 Argon2id，数据库会话记录只保存随机凭据的摘要。

HTTPS 部署设置 `admin.cookieSecure=true`；反向代理需要保留原 Host，或明确设置 `admin.publicOrigin`，例如 `https://sandbox.internal`。控制台的写请求自动附带 `X-ASB-Console: 1` 并接受来源校验。使用 `admin.existingSecret` 时，Secret 应包含 `admin`、`admin-username`、`admin-password` 三个键。`agentsandboxctl admin-token` 继续用于 CLI 和管理员 API 调用，浏览器登录使用账号密码。

执行就绪端点 /readyz 检查 PostgreSQL。S3 暂时离线时，Service 继续提供命令提交、结果查询和 Runner 回执，文件上传保留待补传状态。完整依赖诊断使用 /dependenciesz，agentsandboxctl verify 会检查 PostgreSQL 与 S3 均可访问。存活检查使用 /healthz。

内置 PostgreSQL 与 SeaweedFS 各使用独立 PVC。两者可以分别外接。使用外部 PostgreSQL 时设 `postgres.managed=false`、`postgres.externalSecret`，在对应 Secret 的 `database-url` 键写入连接串。外部 S3 需要现有私有桶，配置 `s3.managed=false`、`s3.endpoint`、`s3.region`、`s3.bucket` 和 `s3.externalSecret`，该 Secret 使用 `s3-access`、`s3-secret`。服务身份需要对本桶执行 HEAD 和对平台对象执行 PUT、GET、DELETE。外部 API 与数据端点可以使用组织信任的私有 CA。Rust SDK 使用 `SANDBOX_CA_FILE` 附加私有 CA，节点登记 CLI 使用 `ASB_API_CA_FILE`，Server 访问外部 S3 时使用 `ASB_S3_CA_FILE`。Python、Node 和 Go 可分别配置系统信任、`NODE_EXTRA_CA_CERTS` 和 `SSL_CERT_FILE`。

`upgrade` 使用同一 release 和已安装凭据。卸载保留数据卷和对应访问凭据，外部存储的生命周期由部署方管理。备份时同时保留 PostgreSQL、对象桶及受管节点尚未交付的暂存材料。

## 登记执行管理器

1. 安装 `agentsandbox-runner` 和 `agentsandbox-guest`。管理器配置、证书、私钥和本地回执日志只允许该服务身份访问。每个管理器使用独立证书和持久目录，同一身份只运行一个 Runner。
2. 使用管理权限执行 `agentsandboxctl --config deploy/install.yaml enroll --id docker-build --kind docker --output ./runner-pki --api-url https://sandbox.internal/api/v1`。将公开 CA、客户端证书和私钥放到 Runner 节点。也可以自备由部署 CA 签发的客户端证书，在控制台登记证书 DER 的 SHA-256。
3. 根据 [Docker Runner 示例](examples/docker-runner.json) 配置 mTLS 地址和宿主条件，运行 `agentsandbox-runner /etc/agentsandbox/runner.json`。配置原生端点的非敏感信息可以通过管理器登记设置，密钥和受信文件保留在 Runner。部署两个能看到同一物理预算的管理器时，使用相同的 `capacity_key`，或为各管理器分配互不重叠的预算。
4. 待管理器报告心跳和能力后，从项目的执行配置授权该管理器。新项目可以设置默认管理器、镜像、资源预算与并发限制，SDK 可显式选择已获准的目标。

| 管理器 | 需要准备的选项和文件 |
| --- | --- |
| Linux 工作站 | `kind=local`，`options.workspace_root` 必须是管理员授权的实际目录，`work_uid` 为无特权 UID。命令在工作站账户权限内运行，各额外隔离能力以报告为准。 |
| Docker | 设置 Runner 本地 Unix socket，或 HTTPS Engine 的 `endpoint`、`ca`、`client_cert` 和 `client_key`。工作负载容器接收自有来宾工具并以无特权 UID 启动命令。配置 `handlers.gvisor` 或 `handlers.kata` 后要通过实际探针。 |
| Kubernetes | Runner 安装 kubectl，配置 `namespace`、`guest_image`，按需指定 `kubeconfig` 和 `context`。集群内可用 ServiceAccount。隔离运行时逐节点探测，调度时仅选择该版本已验证的节点。[工作负载 ServiceAccount 示例](examples/kubernetes-runner-rbac.yaml) 提供本命名空间的 Pod、pods/exec、网络策略权限及节点只读权限。启用 Cilium 白名单时，还需为该命名空间的 `ciliumnetworkpolicies` 授予 create、get、patch、update、delete。磁盘指标无采样时显示未知。 |
| SSH | `options.hosts` 将 SDK 提供的主机别名映射到 `hostname,user,port,credential_ref,trust_ref,key_file,known_hosts,workspace`。纯 SSH 仅使用原通道和持久回执。配置 `resident=true` 的主机应预装来宾工具，并设置 `guest_path` 和可写的受保护 `state_root`。 |
| Firecracker | Linux KVM 节点准备 `jailer,firecracker,jail_root,jail_uid,jail_gid`，以 `options.templates.<别名>` 导入只读 `kernel,rootfs`。可预置每台活动 VM 独享的 TAP。Linux 根盘写入匹配架构的 guest，启用 [来宾 vsock 服务](examples/vm-guest.service)。 |
| Windows VM | Linux 宿主设置 `provider=qemu,uri,network`，镜像别名包含管理员准备的 `qcow2`。Windows 宿主设置 `provider=hyperv,switch`，镜像别名包含 `vhdx`。模板内准备启动方式、网络驱动、OpenSSH 服务和 Windows 版 guest，并用 `guest_ssh` 配置账号、密钥、已知主机 CA／公钥及固定 guest 路径。Windows 来宾需要与监督账户不同的非管理员作业账户。准备受保护的工作目录与凭据文件后，使用 [Windows 来宾准备脚本](examples/prepare-windows-guest.ps1) 设置 ACL 和环境。作业账户需具有批处理登录权限，监督服务需具有 CreateProcessAsUser 所需的用户权限。来宾创建受限令牌，将挂起的子进程登记到 Job Object 后才恢复执行。 |

Kubernetes 可配置 `network_canary.allowed` 与 `network_canary.blocked`，均为管理员控制且基础网络原可达的 `host:port`。准入依据真实工作负载验证默认网络、拒绝出口和相应隔离处理器。在部署了 Cilium DNS 策略的集群，可以开启 `cilium_dns` 验证域名白名单。每次调用如果需要比共享工作区更严格、而当前后端无法单独强制的规则，会收到能力错误。[Cilium DNS 策略](https://docs.cilium.io/en/stable/security/dns/)

## 镜像与执行器

`deploy/Dockerfile` 提供 server、runner 和 guest 构建目标。guest 镜像用于 Kubernetes 的工具注入。宿主 Runner 所使用的 Docker、Kubernetes、OpenSSH、虚拟化和证书工具必须与所在节点匹配。生产控制面和工作负载使用不同身份，管理 socket、集群密钥、控制面数据库凭据只挂载给对应管理组件。

## 服务数据通道与持久工作区

通过 `dataGateway.enabled`、`dataGateway.publicOrigin`、`service.dataPort` 启用独立数据地址，支持 HTTP/1.1 与 WebSocket 转发。脚本预览另需 `dataGateway.domain` 的独立工作负载域、通配 DNS / 私有证书。启用时 server 限一个副本并以 Recreate 更新，升级会断开数据连接，原执行仍可查回。[接口、限制与部署说明](../docs/runtime-sdk.md)

Kubernetes Runner 的工作负载命名空间需 PVC get/create/delete 权限，管理器可指定 `storage_class`。持久卷真实数据按显式删除处理，与七天追踪留存分开；声明容量是否硬限制取决于具体存储实现。
