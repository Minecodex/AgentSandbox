# AgentSandbox

面向 Agent 的多后端执行环境与行为观测平台。目前提供架构设计、接口草案和可直接打开的离线交互 Demo；真实 Server、执行器和四语言 SDK 尚未实现。

规划支持本机 Shell、Docker、Kubernetes、gVisor、Kata、已有 VM／SSH、Firecracker 和 Windows VM。以项目、业务会话、操作和 Span 关联执行结果、文件变化、网络目的地、交付文件与环境释放回执。

## 查看设计与 Demo

- [设计总览与功能入口](docs/README.md)
- [控制台与项目配置](docs/console.md)
- [资源管理器](docs/resource-managers.md)
- [执行链路与恢复](docs/execution-loop.md)
- [SDK 调用与返回值](docs/sdk-surface.md)
- [命令、后台运行与持久 Shell](docs/commands-and-sessions.md)
- [工作区释放回执](docs/environment-release.md)
- [OpenAPI 草案](docs/contracts/execution.openapi.json)

下载或克隆仓库后，用浏览器打开 [docs/demo/index.html](docs/demo/index.html)。Demo 使用模拟数据，状态保存在当前浏览器标签页，不会连接或执行真实主机命令。支持中英文及深浅色界面。

![运行总览](docs/demo/previews/overview.jpg)

## 修改与验证 Demo

需要 Node.js 24 或以上版本，以及本机 Chrome、Edge 或 Chromium。

```sh
cd docs/demo
npm ci
npm run check
npm run build
npm test
```

构建资源随仓库提供，直接查看 Demo 无需安装依赖。浏览器测试使用本地 HTML；可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定浏览器路径。第三方资源许可见 [THIRD_PARTY_NOTICES.txt](docs/demo/assets/THIRD_PARTY_NOTICES.txt)。
