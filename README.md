# Gemini 网页连接 DeepWrite

把 Gemini 网页的 MCP 工具请求转发到本机 DeepWrite，使用网页账号本身提供的能力完成读取、修改和保存。这里整理了实际部署代码、Windows 操作步骤、故障经验和验证方法。

**当前记录的成功路线是 Gemini 网页 Developer Mode 直连 DeepWrite 工具。** 无需模型 API Key，也不切换 Gemini CLI 或 Antigravity。网页账号的资格、模型、额度和收费仍以 Google 的实际规则为准。

```mermaid
flowchart LR
  G[Gemini 网页 Developer Mode] -->|HTTPS MCP| T[Cloudflare Quick Tunnel]
  T --> H[本机回环 HTTP 网关]
  H --> S[按需启动 stdio 后端]
  S --> D[DeepWrite 原生 MCP]
```

默认 HTTP 端口为 `127.0.0.1:18745`，公网连接路径为 `/mcp/<本机随机令牌>`。这是静态令牌 URL 路线，**当前入口没有启用 OAuth**。旧的 OAuth 授权页面、Easy MCP 文件交接和 Voyager 都不是这条链路的必需组件。

## 使用前必看

**每次任务都选择 Task（任务）模式，并在输入框用 `@` 点选已连接的 `DeepWrite 网页` 应用，再发送要求；不要使用 Chat（聊天）模式执行本项目的 DeepWrite 操作。** 确认应用标签实际出现，不能只粘贴同名字样。完整步骤和提示示例见[使用注意事项](docs/USAGE.md)。

## 从哪里开始

| 需要 | 文档 |
| --- | --- |
| 每次如何选模式、@应用和发送任务 | [使用注意事项](docs/USAGE.md) |
| 在另一台 Windows 电脑完整部署 | [部署手册](docs/DEPLOYMENT.md) |
| 一直“正在连接”、点允许后无输出 | [排错手册](docs/TROUBLESHOOTING.md) |
| 确认真正在读写，而非只看到“已连接” | [验证与监控](docs/VERIFICATION.md) |
| 了解本次真实故障和修复证据 | [2026-11-29 实测记录](docs/EXPERIENCE-2026-11-29.md) |
| 查看仓库整理版本的测试范围 | [发布验证记录](docs/RELEASE-VALIDATION.md) |
| 直接交给其他智能体部署 | [部署工单](docs/AGENT-HANDOFF.md) |

## 快速操作

需要 Windows 10/11、PowerShell 7、Node.js 22+、已安装的 DeepWrite 和 cloudflared。先确认 Gemini 账号确实有自定义 MCP / Developer Mode 入口。下载来源见部署手册；本仓库不携带软件安装包和登录态。

```powershell
git clone https://github.com/zxh1463114801-bot/deepwrite--gemini.git
Set-Location -LiteralPath '.\deepwrite--gemini'
npm run check
npm test

# 换成这台电脑的真实路径；首次配置生成全新的本机密钥。
pwsh -NoProfile -File '.\scripts\configure.ps1' `
  -DeepWriteExe 'D:\Apps\DeepWrite\DeepWrite.exe' `
  -CloudflaredExe 'D:\Tools\cloudflared.exe'

# 先打开 DeepWrite，等待主界面加载；先验证本机。
pwsh -NoProfile -File '.\scripts\start.ps1' -LocalOnly
node '.\scripts\verify.cjs'

# 再启动公网入口并验证。
pwsh -NoProfile -File '.\scripts\start.ps1'
node '.\scripts\verify.cjs' --public
```

用本机编辑器打开 `runtime/connection-url.private.txt`，把完整内容填入 Gemini 的 MCP Server URL 输入框，再连接并进行网页端验收。不要将该文件上传到 GitHub、交接目录或聊天附件。

```powershell
# 最近十分钟的工具调用结果；不打印正文、参数或会话标识。
node '.\scripts\trace-summary.cjs' --minutes 10

# 断开本部署的公网入口及桥接；保留数据，不关闭 DeepWrite。
pwsh -NoProfile -File '.\scripts\stop.ps1'
```

## 验证记录与边界

2026-11-29，北京时间 10:58—11:40，在原部署实例记录到 78 次成功读取、63 次成功写入。11:43 又核对了 DeepWrite 的 63 个近期保存文档，涉及 21 章正文和 42 份章卡，并回读了两个目标，确认内容完整且有 revision。详情和统计口径见[实测记录](docs/EXPERIENCE-2026-11-29.md)。

本仓库从当时运行的桥接核心整理而来，将安装路径改为配置，并让双对话插件成为显式可选项。**原实例的网页实测记录不等于本仓库每个新安装均已通过网页验收。** 每台电脑仍须完成本机、公网、Gemini 实际工具调用和独立测试文档回读四层检查。

- DeepWrite 原部署实测版本为 1.9.2；原生 MCP 使用安装包内部入口，应用升级后必须重新检查。
- 默认原生模式不要求安装双对话插件。可选插件须在目标电脑已经正常安装；本仓库没有捆绑插件。
- Quick Tunnel 地址可能在重启后改变，无可用性保证，也不支持 SSE。本桥接使用 JSON HTTP 请求响应，GET 返回 405。
- HTTP 200、页面“已连接”、`activeRunCount: 0` 都不能单独证明小说修改成功或任务完成。
- 网关保留会话初始化状态，并发工具调用经有界队列串行处理；不会自动重放写入或自动合并版本冲突。

代码仅依赖 Node.js 内置模块。运行时配置、令牌、日志、会话和备份均默认在被 Git 忽略的 `runtime/` 中。MIT 许可证见 [LICENSE](LICENSE)。
