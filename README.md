# AgentSandbox

<div align="center">

![Status](https://img.shields.io/badge/status-development-5667ff)
![Rust](https://img.shields.io/badge/Rust-1.97.1-dea584)
![SDK](https://img.shields.io/badge/SDK-Python%20%7C%20Go%20%7C%20Rust%20%7C%20Node.js-5667ff)
![React](https://img.shields.io/badge/React-19-149ECA)
![Kubernetes](https://img.shields.io/badge/deploy-Kubernetes-326CE5)

**面向自研 Harness Agent 的私有化执行与观测平台**

从创建执行环境，到读改测、后台服务与行为追踪。

[核心能力](#核心能力) · [执行后端](#执行后端) · [架构](#架构) · [快速部署](#快速部署) · [SDK 接入](#接入-sdk) · [开发与测试](#开发与测试) · [文档](#文档)

</div>

---

## 概述

AgentSandbox 为用户自行研发的 Harness Agent 提供执行环境、命令与文件工具、后台服务访问、断线查回和行为记录。模型调用、任务规划、工具选择和业务记忆由 Harness 管理，沙箱负责实际执行与结果交付。

管理员接入 Docker、Kubernetes、工作站、SSH 或虚拟化管理器，再将可用管理器授权给项目。应用通过 SDK 按需创建、连接或领取沙箱；实例自动纳入平台管理，无需事先登记每台容器或 VM。

控制台按项目、业务会话和操作关联执行位置、文件变化、服务访问、耗时与释放回执，支持中文、英文及浅色、深色主题。

> **开发状态**
>
> 当前仓库处于持续开发与验收阶段，包版本为 `0.1.0`，不承诺历史数据和旧接口兼容。本文使用源码构建与私有镜像部署方式；各后端的功能与真机验证范围见[执行平台](docs/platform.md)。

![AgentSandbox 运行总览：管理器健康、节点利用率与调度容量](docs/images/overview.png)

## 核心能力

### 通用执行与读改测

支持结构化 argv、Shell 命令、前台结果、后台服务、运行时限、增量日志及显式中断。可复用工作区在多次调用间保留文件和依赖，一次性任务按原生释放回执回收环境。

文件工具覆盖文本与二进制读写、分段读取、目录、搜索、stat、条件写入、重命名、删除和适用后端的 POSIX 权限。源码可来自工作树副本、固定 Git 提交或经授权的已有目录；声明产物后，可在环境释放后继续下载已冻结并校验的文件。

### 项目、会话与行为观测

SDK 绑定项目和业务 session，每次操作保留独立身份、执行回执和 trace/span。会话与调用各有 labels 数组，`title` 标签可作为会话标题，未设置时使用 session ID；界面支持按项目、标题和标签筛选。

执行结果、产物交付、证据索引和环境释放分别确认。最小控制回执先持久化，观测索引异步处理；普通项目可以在明确标注采集缺口的情况下继续执行。业务会话的记录与内容统一保留七天，查询和下载不续期。

![执行观测：操作名称、会话、项目、执行结果与追踪状态](docs/images/observability.png)

### 交互终端与服务通道

Linux PTY 支持实时输入、尺寸调整、Ctrl-C、显式停止和按输出游标续看。断开观察不会重新运行命令，控制台只读观察 SDK 已创建的终端。

独立数据入口提供流式 HTTP、SSE、WebSocket 和 TCP-over-WebSocket。访问使用限定原实例、端口或终端的短期票据，记录独立 span、两层标签、状态和字节数；项目凭据撤销后，相应通道也会失效。数据载荷不逐块等待观测索引。

### 初始化、持久工作区与模板预热

初始化使用固定命令 ID 和逐步回执，全部成功后实例才交给 Harness；失败按原实例清理，客户端观察超时不会重复初始化。

Docker named volume 和 Kubernetes PVC 可作为持久工作区，支持原生只读挂载、独占租用、声明配额及删除保护。工作区真实数据由独立卷生命周期管理，不随七天追踪记录自动删除。

项目可按固定模板版本维护预热目标。SDK 原子领取已初始化实例，每个实例只领取一次，使用后销毁并补充新实例；预热占用真实容量与项目并发。

## 执行后端

不同后端通过能力报告和准入检查决定可用功能，SDK 不自动更换管理器或把失败请求改投另一台机器。

| 执行形式 | 接入方式与范围 |
| --- | --- |
| 本机原生 Shell | 在授权工作目录中执行，使用独立监督状态与受限作业身份；隔离范围取决于宿主配置。 |
| Docker | 本机 Unix socket 或 HTTPS Engine API；提供容器创建、命令、文件和生命周期管理。 |
| Kubernetes | 集群凭据、工作负载命名空间与 guest 工具镜像；绑定真实 Pod UID。 |
| gVisor / Kata | 复用 Docker runtime 或 Kubernetes RuntimeClass，在已验证的节点调度。 |
| 用户已有 VM / SSH | 使用管理员配置的主机别名、凭据引用及主机密钥信任；驻留 guest 提供更多受管能力。 |
| Firecracker MicroVM | Linux KVM、jailer、导入的内核与根盘，以及来宾 vsock 服务。 |
| Windows VM | libvirt/QEMU 或 Hyper-V，配合预置 Windows 镜像、OpenSSH 和 Windows guest。 |

Docker、Kubernetes、本机和 SSH 有原生链路验收；gVisor、Kata、Firecracker 和 Windows 虚拟化驱动还需在具备相应宿主条件的环境完成真机验收，驱动模拟测试不替代该结论。

目前明确保留的边界包括 Windows ConPTY、GPU、Jupyter 代码上下文、完整 VM 内存／系统盘检查点和多副本数据网关。文件、日志、工作区快照及消息均有明确限额，见[运行时工具与限制](docs/runtime-sdk.md)。

## 架构

控制面、执行适配器和来宾工具使用 Rust，Web 控制台使用 React、TypeScript 和 HeroUI。执行控制、流式数据与异步观测按职责分开。

| 组件 | 职责 |
| --- | --- |
| `agentsandbox-server` | 项目接口、准入、身份、租约、执行账本和真实 Web 控制台；独立监听数据入口与 Runner mTLS 入口。 |
| `agentsandbox-server worker` | 后台协调、排队、回执核对、观测索引、材料导出、过期清理及预热补充。 |
| `agentsandbox-runner` | 主动领取工作，调用原生后端，保留原对象绑定和待交付材料，并回连数据网关。 |
| `agentsandbox-guest` | 来宾内的命令监督、文件工具、进程树管理、PTY、回执及工作区材料。 |
| `agentsandboxctl` | Kubernetes 安装预检、计划、安装、升级、状态检查、验证和 Runner 证书登记。 |

| 依赖 | 用途 |
| --- | --- |
| PostgreSQL | 项目、身份、实例、任务、租约、原始回执和观测状态。 |
| S3 兼容对象存储 | 源码、文件材料与冻结产物；默认可部署 SeaweedFS，也可使用外部存储。 |
| 原生执行后端 | Docker Engine、Kubernetes、OpenSSH、Firecracker、libvirt 或 Hyper-V。 |

Runner 使用独立双向 TLS 身份与控制面通信，管理 socket、集群凭据和宿主密钥保留在对应管理组件。详细设计见[执行链路](docs/platform.md)和[运行时架构](docs/harness-runtime.md)。

## 快速部署

### 前置条件

- 可访问的 Kubernetes 集群、具备安装权限的 kubeconfig、可用 StorageClass，以及 Helm 3 和 kubectl。
- 开发机使用 Node.js 24；Docker 使用 Linux 容器模式，仓库构建器提供 Rust 1.97.1。
- Runner 所在执行网络可以访问相应后端；证书登记使用 OpenSSL。
- 集群可拉取或已导入本次构建的 Server 与 guest 镜像。Runner 另行部署，并按后端准备必要工具。

### 从源码构建

```sh
git clone https://github.com/Minecodex/AgentSandbox.git
cd AgentSandbox

cd docs/demo
npm ci
npm run build
cd ../..

node tests/dev.mjs start
node tests/images.mjs
```

镜像名称记录在 `artifacts/images.json`，Linux 可执行文件位于 `artifacts/bin/`。按部署环境将镜像推送到自己的私有仓库或导入集群节点，并在 Helm values 中使用对应地址与标签。

Linux 安装机可使用 `artifacts/bin/agentsandboxctl`。Windows 安装机继续运行 `node tests/windows.mjs`，使用 `artifacts/bin/windows-amd64/agentsandboxctl.exe`。构建结束后可运行 `node tests/dev.mjs stop` 停止开发构建容器。

### 配置与安装

复制 `deploy/install.example.yaml` 为 `deploy/install.yaml`，明确设置 Kubernetes context、namespace、Chart 路径和 values 文件。路径按安装配置文件所在目录解析，例如：

```yaml
release: agentsandbox
namespace: agentsandbox
context: your-context
chart: helm/agentsandbox
values: values.local.yaml
timeout: 10m
```

在 `deploy/values.local.yaml` 中设置私有镜像与固定管理员账号，例如：

```yaml
image:
  repository: your-registry/agentsandbox/server
  tag: your-build-tag
admin:
  username: admin
  password: replace-with-your-password
```

将对应平台的 CLI 加入 PATH 后执行：

```sh
agentsandboxctl --config deploy/install.yaml preflight
agentsandboxctl --config deploy/install.yaml plan
agentsandboxctl --config deploy/install.yaml install
agentsandboxctl --config deploy/install.yaml status
agentsandboxctl --config deploy/install.yaml verify
```

每步成功后再继续。默认 Service 为 ClusterIP，通过私有入口或 port-forward 访问控制台与 `/api/v1`。仓库默认管理员为 `admin` / `admin123`，可通过上述配置替换；项目 SDK 使用控制台签发的独立项目密钥。

### 接入管理器和项目

1. 使用 `agentsandboxctl enroll` 为 Runner 签发独立证书并登记公开指纹。
2. 配置并运行 Runner：Docker 使用 Engine API，Kubernetes 使用集群凭据、命名空间和 guest 镜像，SSH 使用已授权的主机及凭据引用。
3. 等待管理器报告心跳、能力和节点容量，在项目的「执行配置」中授权管理器，设置默认镜像、资源、TTL 与并发。
4. 为该项目签发密钥，应用即可通过 SDK 按需创建实例并执行任务。

安装控制面后仍需完成 Runner 接入。证书、各后端配置和权限示例见[私有部署](deploy/README.md)。

### 可选数据入口

启用流式服务和终端数据连接时配置 `dataGateway.enabled`、可从 SDK 网络访问的 `dataGateway.publicOrigin` 和 `service.dataPort`。浏览器脚本预览还需要独立的工作负载域名、DNS、证书和入口；未配置独立域名时保留受限网页模式。

当前数据网关使用单个 Server 副本，Chart 强制 `server.replicas=1` 并采用 Recreate 更新。升级会断开数据连接，原执行可按身份查回。详见[数据入口与持久工作区](docs/runtime-sdk.md#私有部署数据入口)。

## 接入 SDK

四语言客户端使用同一控制协议，显式设置私有 API 根地址、项目 ID 和项目凭据。

| 语言 | 仓库内的接入方式 |
| --- | --- |
| Python 3.10+ | `python -m pip install ./sdks/python` |
| Node.js 22+ | `npm install ./sdks/node`，包名 `@agentsandbox/sdk` |
| Go 1.23+ | 独立 module：`github.com/Minecodex/AgentSandbox/sdks/go` |
| Rust | 使用 `sdks/rust` 的 `agentsandbox` crate，可通过 path 依赖接入。 |

以下 Python 示例在同一工作区写入、执行并交付文件；默认执行管理器需要先在项目中配置：

```python
import asyncio
import os
from agentsandbox import SandboxClient, RunCommandOpts

async def main():
    client = SandboxClient(
        base_url=os.environ["SANDBOX_BASE_URL"],
        project_id=os.environ["SANDBOX_PROJECT"],
        token=os.environ["SANDBOX_TOKEN"],
    )
    try:
        session = client.session(
            "build-42", labels=[{"key": "title", "value": "构建检查"}]
        )
        box = await session.create_container(image="debian:bookworm-slim")
        try:
            await box.files.write_text("notes.md", "ready\n")
            execution = await box.commands.run(
                ["cat", "notes.md"],
                opts=RunCommandOpts(
                    outputs=[{"path": "notes.md", "required": True}]
                ),
            )
            print(execution.exit_code, execution.logs.stdout)
        finally:
            await (await box.destroy()).wait()

        report = await execution.outputs.wait()
        for item in report.files:
            if item.status == "ready":
                file = await execution.outputs.download(item.path)
                print(file.bytes)
    finally:
        await client.close()

asyncio.run(main())
```

后台命令、持久 Shell、PTY、服务通道、初始化、卷和预热的四语言入口见[运行时 SDK](docs/runtime-sdk.md)；等待、结果与释放语义见[SDK 使用说明](docs/sdk-surface.md)。

![SDK 接入：项目配置、四语言示例与调度预检](docs/images/sdk.png)

## 开发与测试

前端源码和真实控制台入口位于 `docs/demo/src/`，生产静态资源位于 `web/`。修改后构建会同时更新真实控制台与离线 Demo。

```sh
cd docs/demo
npm ci
npm run check
npm test
npm run build
```

在仓库根目录运行 SDK、契约和 Rust 检查：

```sh
python -m pip install ./sdks/python jsonschema cryptography
python -m unittest discover -s sdks/python/tests
node sdks/node/test.mjs
python tests/check_contracts.py
python tests/runtime_contracts.py

node tests/dev.mjs start
node tests/dev.mjs cargo test --workspace --locked
node tests/dev.mjs stop
```

完整原生验收使用 `node tests/acceptance.mjs`，按顺序执行真实执行、恢复、SDK、Kubernetes、界面及包验证，并清理本轮测试资源。浏览器测试还需准备与 Playwright 匹配的 Chromium；环境准备和分项入口见[开发与验收](docs/platform.md#开发与验收)。

本机重型构建与 Docker 测试统一使用 `tests/resources.mjs`：开发组最多 2 核、4 GiB、禁用 swap；Rust 单次构建最多 1.5 核、3 GiB、Cargo 并行数为 1，编译缓存放 Linux 卷。各全量构建和验收串行运行，已有缓存复用；构建与验收后的临时容器和镜像按所有权清理。

直接打开[离线 Demo](docs/demo/index.html)可体验模拟调度与异步证据处理；真实执行、驱动模拟与界面演示的验证范围分别说明，不互相替代。

## 文档

| 文档 | 内容 |
| --- | --- |
| [文档总索引](docs/README.md) | 产品设计、控制台与离线演示。 |
| [执行平台](docs/platform.md) | Server、Runner、guest、执行链路与验证范围。 |
| [自研 Harness 接入](docs/harness.md) | 工具循环、上游差异及能力边界。 |
| [运行时 SDK](docs/runtime-sdk.md) | PTY、服务、卷、初始化、预热与限额。 |
| [SDK 语义](docs/sdk-surface.md) | 结果、错误、等待、恢复与产物句柄。 |
| [管理器接入](docs/resource-managers.md) | 原生后端条件、项目授权与调度约束。 |
| [会话留存与存储](docs/retention-and-storage.md) | 七天到期、材料清理和产物配额。 |
| [私有部署](deploy/README.md) | Helm、证书、账号、存储与 Runner 配置。 |
| [OpenAPI](docs/contracts/execution.openapi.json) | 项目、执行、生命周期与观测接口契约。 |

## 贡献

欢迎通过 [Issues](https://github.com/Minecodex/AgentSandbox/issues) 报告问题，或提交 Pull Request。功能与架构变更应同步更新相关设计、接口契约和适用测试。实际部署配置、凭据与验收产物保存在忽略的 `artifacts/`，第三方前端资源声明见 [THIRD_PARTY_NOTICES](web/assets/THIRD_PARTY_NOTICES.txt)。
