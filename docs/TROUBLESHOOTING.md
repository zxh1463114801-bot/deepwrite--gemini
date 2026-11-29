# 排错：正在连接、没有输出、批准后卡住

排错顺序是浏览器能否访问 Gemini → 公网隧道 → 网关协议 → DeepWrite 工具结果 → 内容保存 → 网页是否收到结果。一个环节健康不能代表整条链路健康。

## 快速定位

| 现象/证据 | 可以得出的结论 | 操作 |
| --- | --- | --- |
| 页面 `ERR_CONNECTION_TIMED_OUT` | 浏览器到 Gemini 的网络失败 | 检查实际代理、DNS和网络，先恢复网页 |
| 当前选择 Chat，或没有实际 @应用标签 | 不符合本项目的网页操作步骤 | 选择 Task，在输入框用 `@` 点选 DeepWrite 网页，确认标签后再发只读状态请求 |
| 页面“已连接”，没有 `tools/call` | 尚未证实模型使用了工具 | 先检查 Task 模式和 @DeepWrite 网页标签，再核对日志 |
| HTTP 200，但 `toolError: true` | 工具失败 | 依具体 `external.*` 错误处理 |
| HTTP 200，但有 JSON-RPC `error` | 协议/后端失败 | 查 `errorCode`、后端和会话状态 |
| 429 | 某一层限流或队列繁忙 | 区分本机 `queue_busy` 与隧道错误，减少并发，等待后按实际状态续接 |
| 404 且旧 session | 会话未知、删除、过期或 issuer 已变 | 客户端重新 initialize；必要时重建连接，不能拼接其它会话 |
| `external.stale_revision` | 写入版本过时，本次写入被拒绝 | 重新读取目标、重新评估修改、使用新 baseRevision |
| `external.approval_pending` | DeepWrite 等待用户确认这个客户端 | 核对弹窗后允许，再重试该步骤 |
| `external.unauthorized` | 客户端被拒绝 | 等待用户明确授权，不循环重试或改权限文件 |
| `external.busy` | 目标、共享资源或编辑器正忙 | 只处理受影响目标，等待后重新读取 |
| 日志 `disconnected` | 本地响应未正常结束 | 不是永久 pending；写操作需查审计/回读后再决定续接 |
| 网关和原生审计成功，但页面仍转圈 | 本机执行成功，网页呈现/续接尚未证实 | 保留已执行状态，核对具体待批准目标，避免整批重发 |

## 1. 先做后台检查

先按[使用注意事项](USAGE.md)核对网页选择的是 **Task**，并已通过 `@` 菜单实际选中 **DeepWrite 网页**。保存了连接配置不等于这次任务已经引用该应用。

```powershell
node '.\scripts\trace-summary.cjs' --minutes 10
node '.\scripts\verify.cjs'
node '.\scripts\verify.cjs' --public
```

`verify.cjs` 的调用本身也会进入日志。核对 Gemini 时记录探针开始时间，先查看探针前的时间窗口，或与 DeepWrite 原生审计里的客户端身份对应。不要把自己的读取当成 Gemini 的读取。

查看私有 `server.stderr.log` 和 `tunnel.stderr.log`。分享错误时只截取脱敏片段，不上传配置、完整 URL、会话文件或整个日志目录。

## 2. 浏览器网络失败与代理

本次实际故障曾出现：Clash 进程和本机代理端口可用，但 Windows `ProxyEnable` 为 `0`，Chrome 没有独立代理参数，Gemini 页面刷新后报超时。恢复既有系统代理、清理 DNS 缓存并使 Chrome 网络服务重新读取设置后，网页恢复，随后出现真实读写。

只读检查：

```powershell
Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' `
  -Name ProxyEnable,ProxyServer,ProxyOverride
Resolve-DnsName gemini.google.com
# 把端口换成该电脑代理软件中实际显示的端口。
Test-NetConnection 127.0.0.1 -Port 7890
```

这只是一次已确认故障的诊断方法。TUN、PAC、浏览器独立代理等配置会改变判断，`ProxyEnable=0` 本身不等于所有电脑都有故障。不要把原机器的代理地址、DNS IP 或注册表备份复制到其它电脑。

修复前保存本机原设置；优先使用当前代理软件的系统代理开关恢复用户原有配置。只有存在缓存异常证据时才清理 DNS；不要默认结束所有 Chrome 进程或关闭用户标签页。后台 HTTP 成功也不能证明用户当前浏览器采用了相同代理。

## 3. 批准与“断连”要按目标核对

Gemini 的工具批准与 DeepWrite 的外部客户端授权是两个环节。允许一个客户端连接，不代表每个网页工具卡片都已经批准。

曾出现：一笔写入已经在 DeepWrite 审计中记为 `ok`，revision 也已改变；网页另有一笔针对不同文档的 `write document` 等待批准。不能把这两笔混为同一笔，更不能据此宣布“每点允许就断开”。

核对每次具体的时间、工具、目标和 revision；网关日志不保存正文或工具参数，目标映射需结合应用审计、网页工具卡片与只读元数据。不要把不同会话的 DELETE 解释成当前写入的会话被删除。

若没有浏览器侧响应证据，本地 `finish` 只能证明本地发送结束，不能证明 Google 或页面已经消费结果。允许之后一直转圈的所有情况，并未被统一归因为某个浏览器、汉化、Voyager 或 SSE 问题。

## 4. 会话恢复与并发

网关持久化实际收到的 initialize、initialized 通知、协商结果和客户端身份。服务重启后只恢复协议状态，**不重放 tools/call**，因此不会因为恢复机制自动重复写正文。

会话状态受 issuer、clientId、有效期等约束。未知/删除/过期会话依然拒绝；Quick Tunnel 域名变化后旧 issuer 的状态不能直接复用。MCP 客户端收到会话 404 应重新初始化，但不能假定每个网页都自动正确处理缓存。

工具调用有全局串行队列和等待上限。持有更多会话并不意味着可以无限并行写入；减少一次任务中的并行工具调用，按目标逐个读、改、写、回读。429 的失败调用不能计作成功。

## 5. 版本冲突

`write_document` 替换整篇文档，使用最新一次读取返回的 `revision` 作为 `baseRevision`。两者不是连接密钥，也不能随意伪造。

遇到冲突后：重新读取完整目标 → 对照新文本重新评估编辑 → 使用新 revision 发送经重新确认的内容。桥接只附加此指引，保留原始错误，不会自动合并、自动重试或将失败伪装成成功。

## 6. 看不到输出时能知道什么

网页提供的执行步骤、工具卡片和 Event Log 能显示操作进展；本地日志能显示真实工具请求、耗时与错误；DeepWrite 保存记录和回读能显示改动是否落地。这些都不能展示模型内部思考过程。

`activeRunCount` 仅统计 DeepWrite 内置代理，不是 Gemini 网页任务状态。没有新增工具调用也可能是在网页生成阶段，不能单凭静默宣布死锁。反过来，页面写着 Thinking 也不能证明仍在有效执行。

某些网页子任务曾自述没有 DeepWrite 工具。当前没有足够官方证据断言网页所有子任务都继承或都不继承 MCP；Gemini CLI 的 subagent 文档不能外推到网页 Task。先以实际工具请求为准。

## 7. 旧路线的错误

`Invalid origin`、`authorization_form_missing`、`authorization_form_expired` 是此前 OAuth 表单路线出现过的错误。刷新旧授权页不能修复丢失的表单状态。当前随机令牌 URL 入口没有开放 `/authorize`、`/register` 或 `/token`，不要把旧 OAuth 调试步骤继续套用。

Easy MCP 的文件交接是另一条路线：网页改交接文件，本机监听器核对 revision/哈希后导入。它有独立的任务、工作区与导入状态，不等于当前直接调用 DeepWrite 的 `write_document`。本仓库没有打包旧文件交接系统，也不要求安装 Voyager。
