# 工作区终止与释放回执

[实例界面](demo/index.html#instances) · [SDK 的结果与交付](sdk-surface.md) · [OpenAPI](contracts/execution.openapi.json)

[待确认回执界面](demo/previews/environment-release-pending.png) · [释放确认与手机深色界面](demo/previews/environment-release-confirmed-mobile.png)

显式终止是沙箱级动作，影响同一沙箱内所有 Agent 业务会话。它不依赖沙箱是否空闲，不关闭同项目的其他沙箱，也不改动用户已有 VM 的物理生命周期。单条命令的 `interrupt(id)` 仍只停止该命令；`close()` 只关闭本地客户端资源。

| 阶段 | 控制面行为 | 界面和 SDK |
| --- | --- | --- |
| 请求受理 | 持久记录原管理器、节点、后端对象与创建身份，在同一事务将实例置为 `draining` 并取消其未派发队列项。 | 返回 `ReleaseReceipt(state=pending)`，显示受理时间、影响的执行和已取消排队数量。 |
| 停止原工作 | 请求停止原受管前台、后台和 Shell 命令。管理器不可达时保留释放意图，恢复后核对原身份继续处理。 | 原命令确认前保留执行槽与实例预算；不接受新调用，不创建替代命令。 |
| 固定必要材料 | 核对原进程树退出，并把已声明文件等必要材料固定到独立暂存区。 | 文件异步上传和追踪索引可以继续；材料无法采集时明确记录原因。 |
| 后端释放确认 | 平台创建的环境取得删除确认；用户已有环境只确认平台连接断开。 | 实例进入 `terminated`，填入 `confirmed_at`，归还实际持有的容量。 |

暂停和快照继续要求空闲；终止不受这一限制。Shell 在排空时停止接收新命令，已有命令未确认退出前保留其原身份和私有状态，确认后清理 Shell 状态。环境或命令身份被替换时，不把替代对象当作原对象确认删除。

快照、暂停和恢复互斥，实例处于 `updating` 时不再受理另一项生命周期操作。排空同时取消尚未领取的快照、暂停、恢复和 Shell 开关任务。已经领取的任务保留原身份与代次，在原回执确认完成前不派发后端释放，释放原因显示 `lifecycle_pending`。租约超时本身不代表任务已完成；Runner 重新领取时继续核对原任务。实例确认删除后，已取消的生命周期任务不会再派发，迟到回执也不会恢复实例状态。

自然到期保留已有普通前台调用等待原结果的规则，后台、Shell 和残留子进程请求停止；排队和新提交停止进入。用户仍可显式终止已到期的排空工作区，将释放意图升级为中断全部原受管调用。

`ReleaseReceipt` 含 `project_id`、`sandbox_id`、`action=delete|detach`、`state=pending|confirmed`、`requested_at`、`confirmed_at`、`affected_operations`、`cancelled_queue`、`pending_operations`、`command_stop_confirmed` 和 `reason`。原后端不可达、身份不符、命令待退出或文件待固定均可单独说明。影响列表随对应业务会话的统一留存到期清理，执行中和仍需回收的最小租约记录继续服务于实际释放。

`DELETE /projects/{projectId}/environments/{sandboxId}` 返回该回执：实际已确认返回 200，否则返回 202。忙碌本身不构成 409。`GET` 同一路径的 `release` 字段用于只读查询；未请求释放时为 `null`。SDK `kill()`、`destroy()` 与 UI 终止调用同一控制面语义。

```python
release = await box.kill()
print(release.state, release.requested_at, release.confirmed_at)
confirmed = await release.wait()  # 默认只观察 30 秒；可显式覆盖观察上限
```

`get_release()` 与 `wait()` 都不续租、不重发命令、不再次分配环境。等待超时携带最新回执，原释放继续。`destroy()` 在释放请求异常或仍待确认时也关闭本地 box 的传输资源；查询释放由平台控制面提供，本地关闭不等于远端已经释放。

只有纯 SSH 命令通道时，没有可查询的受管进程树就不能承诺远端停止。五次原回执核对仍超时，按平台退出 1 结案并退役平台连接，回执可以确认 `action=detach`，但必须保持 `command_stop_confirmed=false`。这不提供删除用户 VM 或确认远端命令退出的证明。

Rust 控制面在 PostgreSQL 事务中持久化排空、队列取消和释放意图。Runner 通过双向 TLS 领取带租约代次的工作，按原后端对象核对命令停止与释放。离线 Demo 可以独立演练相同语义。[运行架构](platform.md)
