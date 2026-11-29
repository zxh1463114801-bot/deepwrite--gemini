# Windows 部署手册

目标：在另一台电脑使用 Gemini 网页，通过 MCP 读取和修改该电脑上的 DeepWrite 内容；保留网页账号的使用方式。以下命令在仓库根目录的 PowerShell 7 中运行。

## 1. 准备软件和账号

1. 安装 Git、[Node.js 22 或更新版本](https://nodejs.org/en/download)和 [PowerShell 7](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows)。确认 `git --version`、`node --version`、`pwsh --version` 可运行。
2. 从用户原有安装或 DeepWrite 的官方渠道取得 DeepWrite，确认它能正常打开。原实例验证于 1.9.2，不能承诺未来版本保留同一内部 MCP 入口。
3. 从 [cloudflared 官方发布页](https://github.com/cloudflare/cloudflared/releases)下载适合 Windows 的程序，保存为 `cloudflared.exe`。按发布页核对版本和 SHA256，记录在本机部署记录中；不要复制旧机器的二进制、配置或认证状态来冒充新安装验收。
4. 在已登录的 Gemini 网页确认当前账号提供 Developer Mode / 自定义 MCP 功能。官方入口文档见 [Gemini Apps Developer Mode](https://developers.google.com/connected-apps/mcp/dev-mode/usage)。账号没有入口时，记录这一阻碍，不能用 CLI 验证替代网页验收。
5. 确保本机浏览器能访问 Gemini，cloudflared 能建立到 Cloudflare 的连接。代理模式和端口依这台电脑的实际设置，不复制原机器的端口。

## 2. 克隆、检查、生成私有配置

```powershell
git clone https://github.com/zxh1463114801-bot/deepwrite--gemini.git
Set-Location -LiteralPath '.\deepwrite--gemini'
npm run check
if ($LASTEXITCODE -ne 0) { throw '语法检查失败' }
npm test
if ($LASTEXITCODE -ne 0) { throw '离线测试失败' }

pwsh -NoProfile -File '.\scripts\configure.ps1' `
  -DeepWriteExe 'D:\Apps\DeepWrite\DeepWrite.exe' `
  -CloudflaredExe 'D:\Tools\cloudflared.exe'
if ($LASTEXITCODE -ne 0) { throw '配置失败' }
```

两个 EXE 路径必须换成实际路径，支持空格与中文。`configure.ps1` 默认新建 `runtime/`，限制目录 ACL 到当前 Windows 用户和 SYSTEM，生成随机凭据和绝对路径，不打印凭据值。目标目录必须为空，重复配置会拒绝覆盖。

端口冲突或需要单独的私有目录时，在**首次**配置时指定：

```powershell
pwsh -NoProfile -File '.\scripts\configure.ps1' `
  -DeepWriteExe 'D:\Apps\DeepWrite\DeepWrite.exe' `
  -CloudflaredExe 'D:\Tools\cloudflared.exe' `
  -Port 18746 -RuntimeDirectory 'D:\GeminiPrivateRuntime'
```

后续所有命令都要加相同配置路径，例如 `-ConfigPath 'D:\GeminiPrivateRuntime\config.json'`；Node 脚本用 `--config 'D:\GeminiPrivateRuntime\config.json'`。私有目录不要放在公开共享盘、MCP 文件工作区或其它会被上传的目录。

`config.example.json` 仅用于解释字段，不能直接当作有效凭据使用。新电脑必须新生成密钥，不迁移旧电脑的 `config.json`、连接 URL、审批文件或 session 状态。

## 3. 原生 MCP 与可选插件

默认启动方式：

```text
DeepWrite.exe
  resources/app.asar/out/main/extras/external-control/bridge-entry.js
```

程序以 `ELECTRON_RUN_AS_NODE=1` 启动 stdio 入口；DeepWrite 的桌面应用本身仍须运行且 renderer 就绪。Node.js 自身不能代替 Electron 解释 `app.asar` 路径。

应用布局有变化时，可在首次配置传入 `-NativeEntry '实际入口路径'`。不要凭猜测更换路径后直接执行正式作品写入，先完成只读状态检查。

本次整理后的默认模式只使用 DeepWrite 原生工具。读写正文不需要双对话插件、Voyager 或 Easy MCP。

若目标电脑**已安装并启用**双对话插件，且确实需要它的对话工具，可在首次配置时加：

```powershell
# 与 -DeepWriteExe、-CloudflaredExe 一起使用。
-PluginDirectory "$env:USERPROFILE\.deepwrite\plugins\dual-chat"
```

该目录至少须有 `mcp.cjs` 与 `mcp-client.cjs`；实际功能还依赖已经工作的完整插件。原插件包含 `plugin.json`、`main.cjs`、`renderer.js`、`mcp-main.cjs` 等。本仓库不提供插件安装器，不将“发现两个文件”视为插件端到端验证成功。插件模式的授权仍由 DeepWrite 原有机制处理。

## 4. 先验证本机

打开 DeepWrite，等待主界面完成加载；在设置里允许外部智能体操作软件。

```powershell
pwsh -NoProfile -File '.\scripts\start.ps1' -LocalOnly
node '.\scripts\verify.cjs'
if ($LASTEXITCODE -ne 0) { throw '本机只读检查未通过' }
```

检查结果应包含 initialize、initialized 通知、tools/list、实际 `get_app_status`、测试会话删除；`rendererReady` 应为 `true`，不能出现工具错误。工具数量随原生/插件模式及应用版本改变，不能把固定“26 个”写成所有电脑的条件。

如果返回 `external.approval_pending`，在 DeepWrite 的弹窗中核对并允许本次客户端，再运行同一检查。测试客户端名为 `deepwrite-gemini-verifier`，真实 Gemini 客户端可能需要单独授权。若是 `external.unauthorized`，先由用户明确允许重试；不要改授权存储绕过拒绝。

脚本只读，不创建作品，不修改正文。测试成功只证明本机链路。

## 5. 建立公网 HTTPS 入口

```powershell
pwsh -NoProfile -File '.\scripts\start.ps1'
node '.\scripts\verify.cjs' --public
if ($LASTEXITCODE -ne 0) { throw '公网只读检查未通过' }
```

启动脚本将复用属于同一配置的桥接/隧道进程；端口属于其它服务或 PID 身份不匹配时拒绝停止该进程。后台进程默认隐藏窗口。

首次得到公网域名时，脚本更新 `publicUrl`，备份旧配置，重新启动本部署的桥接。公网域名变化时，会将旧 issuer 的 session 状态移入私有备份，不能将旧会话挂到新地址上。备份保留密钥，仍是私有文件。

Quick Tunnel 使用随机 `trycloudflare.com` 域名。重启后可能变化，需要重新填写 Gemini 地址；本仓库没有提供固定域名部署或开机自启。固定域名需另行配置正式 Cloudflare Tunnel，不能只靠改 `publicUrl` 宣称已经完成。

当前入口只接受 `/mcp/<随机令牌>`。不要直接将本机 DeepWrite 控制端口或其它文件服务暴露给公网。不要给此 MCP 隧道加 Quick Tunnel 的交互式邮箱登录；非浏览器 MCP 客户端不能完成该登录。

## 6. 在 Gemini 网页连接

1. 本机打开 `runtime/connection-url.private.txt`，复制完整 URL。内容含访问密钥，只填入 Gemini 的 MCP Server URL 字段。
2. 打开 [Gemini Developer Mode](https://gemini.google.com/devmode)，或从当前网页设置进入相应功能。创建自定义应用，名称可设为“DeepWrite 网页”。界面名称以账号当前显示为准。
3. 填入 URL，查看可用工具和隐私说明，点击 Connect。如果按钮不可用，先查看必填项、连接检查、协议确认和真实错误，不能只归因于浏览器品牌。
4. 本路线没有本地 OAuth 密码输入步骤。若出现旧的 `authorization_form_missing` / OAuth 授权页，应回到此处核对连接配置和服务地址，不能反复刷新旧表单。
5. 在 Gemini 网页选择 **Task（任务）模式，不使用 Chat（聊天）模式**执行本项目的 DeepWrite 操作。发送每次任务前都核对当前模式。
6. 在输入框键入 `@`，从菜单点选已连接的 **DeepWrite 网页**，确认应用标签出现，再发送只读提示，核对网页事件和本机日志。应用名称不同则选择实际连接名；只粘贴 `@DeepWrite 网页` 普通文字不能代替选择应用。

建议首条提示：

> @DeepWrite 网页 请调用 get_app_status，然后 list_works。只报告应用版本、是否就绪和作品名称，不读取正文，不写入，不启动代理。工具失败请报告原始错误码。

上面的 `@DeepWrite 网页` 表示实际选中的应用标签。每次使用的完整注意事项见[使用说明](USAGE.md)。

只有本机日志确实收到来自这次网页操作的工具调用，且网页显示成功结果，才记录“Gemini 实际调用通过”。网页“已连接”不替代这一检查。

## 7. 验证一次独立读写

先由用户明确指定或同意创建一个独立测试短篇/文档，不在真实小说上写测试标记。将测试目标的实际 ID 提供给 Gemini，不能使用别的电脑的作品 ID。

保持 **Task** 模式，并实际 `@` 选择应用后发送：

> @DeepWrite 网页 仅操作这一个独立测试文档。先完整 read_document，沿 nextOffset 读取到 null，记录最新 revision。保留原内容，按本次明确要求添加测试标记，用该 revision 作为 baseRevision 调用 write_document。写入成功后再次完整 read_document，确认标记、全文和新版本。不要操作正式小说。若有版本冲突先重新读取并重新评估，不重放旧内容。最后报告读、写、回读各自是否成功。

再按[验证手册](VERIFICATION.md)交叉核对网关、DeepWrite 审计和回读。只读 `verify.cjs` 不会代替 Gemini 执行这次写入。

正式编辑时写清作品、章节范围、正文/章卡、报告和修改要求。报告内容是编辑材料，不能自动扩大授权范围。长篇章节结构变动与全文替换是不同操作，不能把 `manage_document` 的短篇能力当成长篇结构编辑入口。

## 8. 停止、重启与日常使用

```powershell
pwsh -NoProfile -File '.\scripts\stop.ps1'
pwsh -NoProfile -File '.\scripts\start.ps1'
```

停止脚本只结束该部署匹配的桥接和隧道，不关闭 DeepWrite/浏览器，不删除作品。电脑关机后这些本地进程会停止；重启电脑后需要再次启动服务，并检查公网地址是否变化。session 持久化不等于浏览器任务能自动继续。

开始正式任务前做一次状态检查；过程中优先看日志和保存记录。不要在尚有工具请求执行时为了消除转圈而反复重启网关、重建隧道或整批重发修改。
