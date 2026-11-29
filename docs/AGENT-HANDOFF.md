# 交给另一台电脑上的智能体

以下是一份可直接使用的部署工单。使用者应提供 DeepWrite 和 cloudflared 的真实安装路径，并在需要时完成自己账号的登录和权限确认。

---

请在这台 Windows 电脑部署本仓库，使我能在 **Gemini 网页**使用已连接的 DeepWrite 工具读取和修改内容。保留网页账号使用方式，按以下范围执行。

## 目标与边界

- 仓库：<https://github.com/zxh1463114801-bot/deepwrite--gemini>。
- 先阅读 README、USAGE、DEPLOYMENT、TROUBLESHOOTING 和 VERIFICATION，再执行配置、检查和连接。
- 网页使用要求：每次选择 **Task**，不使用 **Chat** 执行本项目的 DeepWrite 操作；在输入框用 `@` 点选 **DeepWrite 网页**，确认应用标签出现后才发任务，不能只粘贴同名字样。
- 依实际安装路径与现有账号入口工作，不照搬其它电脑的用户名、D 盘路径、代理端口、作品 ID、会话或密钥。
- 默认原生模式即可；双对话插件只有在本机已安装且用户需要时才配置。
- 尽量后台执行。不要为了测试切换用户前台、关闭所有浏览器进程或重启现有正式网关。
- 部署验收只读优先；如需写入，先由我指定或同意一个独立测试文档。部署任务不授权修改正式小说。

## 执行顺序

1. 检查 Windows、PowerShell 7、Node.js 22+、Git、DeepWrite 和 cloudflared。确认 Gemini 网页支持自定义 MCP。记录实际版本，缺哪个补哪个。
2. 克隆仓库至专用目录，检查目录内适用指引。运行 `npm run check`、`npm test`；失败先修复，不跳过。
3. 选择空的私有 runtime 目录，使用 configure.ps1 生成本机随机凭据及目录 ACL。保留已有配置，端口冲突时选择空闲端口。
4. 打开 DeepWrite并确认主界面就绪。`start.ps1 -LocalOnly` 后跑只读 verify.cjs。按原始 `external.*` 错误处理授权；不能改权限文件绕过拒绝。
5. 运行 start.ps1 建立公网入口，再跑 `verify.cjs --public`。检查真实状态结果，不能只访问一个健康页。
6. 将私有 URL 文件的完整内容填入用户 Gemini 的 MCP Server URL 输入框，不在报告里展示。用户已经明确授权连接时，继续完成连接操作；确需登录/敏感凭据时由用户本人处理。
7. 在 Gemini 网页选择 **Task** 模式，用 `@` 点选 **DeepWrite 网页** 应用，确认标签存在，再调用 get_app_status 和 list_works，核对真实请求及返回。需要网页人工确认时说明具体阻碍，不编造已连接；没有 Task 或应用选项时记录阻碍，不用普通 Chat 回复替代验收。
8. 对我同意的独立文档，让 Gemini 完成一次完整读取、使用最新 baseRevision 写入、完整回读；对应网关、原生审计与保存记录。不要由部署智能体代替 Gemini 写出结果来冒充网页验收。
9. 说明启动、停止、重启电脑后如何恢复，以及 Quick Tunnel 地址变更如何更新。清理自己创建的临时测试会话和测试服务，保留用户需要的部署。

## 错误处理

- Gemini 页面没反应：先确认网页网络、代理与 DNS，再检查 tools/call 是否有进展。不能仅凭 HTTP 200 或 Thinking 文案判断正常。
- 版本冲突：重新读取目标、重新评估修改，用新 revision；不重试旧正文。
- 会话 404：检查 issuer、session 有效期和客户端初始化，不能借用其它会话。
- 429：区分网关队列与隧道限流，减少并发；不宣称无限并行。
- 原生审计已经成功而网页没输出：保留已执行状态，先核对待批准目标，不整批重发。
- 缺少网页功能或无法完成账号登录时，完成其它可验证层，准确报告网页层阻碍。CLI/API 成功不能替代网页成功。

## 验收报告

报告应列实际版本、部署目录、端口、启动/停止命令、测试结果、本机/公网/网页/读写各层证据与未完成事项。不要输出任何密钥、密码、完整私有 URL、session ID、私人目标列表或正文。

明确区分“服务已启动”“网页真实调用成功”“独立文档读写保存通过”和“正式作品任务完成”。只有实际验证过的层次可以写成功。没有部署持续监控时，不说仍在后台监控。

---

相关依据：[Gemini Developer Mode](https://developers.google.com/connected-apps/mcp/dev-mode/usage)、[Cloudflare Quick Tunnel 限制](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)、[MCP 传输与会话](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)、[MCP 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)。这些文档不构成对所有 Gemini 账号功能资格的保证。
