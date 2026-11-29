# 如何证明真的读取、写入和保存

按以下层次记录结果。上层通过不能替代下层验收。

| 层次 | 通过条件 | 仍未证明 |
| --- | --- | --- |
| 离线 | 源码检查、模拟协议/后端测试通过 | 本机软件或公网可用 |
| 本机 | 实际 initialize、tools/list、get_app_status 成功 | Gemini 网页能调用 |
| 公网 | 经当前 HTTPS 域名完成同样的只读调用 | 网页任务执行成功 |
| Gemini 只读 | Task 模式中实际 @DeepWrite 网页，操作对应真实工具请求并返回可见结果 | 写入和保存成功 |
| 独立文档读写 | 指定测试目标写入成功，revision/回读吻合 | 正式任务全部完成 |
| 正式任务 | 授权范围内每个目标与审计要求逐项验收 | 未验证范围的修改质量 |

## 1. 离线检查

```powershell
npm run check
npm test
```

测试使用临时目录和模拟后端，不修改真实作品。覆盖会话隔离/恢复、顺序、超时、队列、版本错误保留、原生/可选插件配置和日志计数。25 个模拟 HTTP 会话不是 25 个真实 Gemini 并发客户端的实测。

## 2. 本机和公网只读探针

```powershell
node '.\scripts\verify.cjs'
node '.\scripts\verify.cjs' --public
```

该脚本使用独立的测试客户端身份，完成协议握手，检查非公开路由和不允许的 Origin/转发 Host 被拒绝，检查原生工具发现和状态，再删除自己的 session。不会调用 `write_document`、`create_work` 或 `run_agent`。

如已知用户授权读取的实际文档 ID，可以完整回读而不打印正文：

```powershell
node '.\scripts\verify.cjs' `
  --work '从本机真实工具结果取得的作品ID' `
  --document '从该作品取得的文档ID'
```

脚本沿 nextOffset 读取到 null，确认分页期间 revision 一致，输出字数、标题、全文 SHA256 和是否有版本号。它不会自动查找或公开用户作品。工具拒绝、revision 改变、超时或部分读取均不能标记为完整验收。

## 3. 按请求配对，而非按日志行数计数

```powershell
node '.\scripts\trace-summary.cjs' --minutes 10
node '.\scripts\trace-summary.cjs' `
  --since '2026-11-29T10:58:00+08:00' `
  --until '2026-11-29T11:40:33+08:00'
```

自定义运行目录时加 `--file 'D:\GeminiPrivateRuntime\transport-trace.jsonl'`。

每个请求会有 received、parsed、completed 等多行。脚本按 requestId 合并，只统计 `tools/call`，分别给出 success、HTTP/RPC/工具错误、断开和未完成请求。`disconnected` 不会被列成一直等待的 pending。旧格式没有 requestId 的日志明确排除，不能靠猜测关联。

`success` 的含义是网关已经完成响应，且没有记录到 HTTP、JSON-RPC 或工具错误。它仍不是“Google 已收到结果”的网络回执，也不是内容质量证明。网关日志不保存完整参数、正文、访问密钥或完整 session ID；仅有工具名无法定位具体哪一章。

输出同时包含 UTC 时间和北京时间的检查时间。用 ISO 时间戳和明确时区筛选，不凭文件修改时间或 PowerShell 隐式日期转换判断“完全没有新请求”。

## 4. 三份证据交叉验证写入

1. **网关结果**：对应 `write_document` 已完成，HTTP 200，无 JSON-RPC error，无 `toolError`/`toolErrorCode`。拒绝/超时/断开单独记录。
2. **DeepWrite 原生审计与元数据**：原实例审计位置为 `%APPDATA%\@deepwrite\desktop\logs\external-control.jsonl`，字段包括 time、client、tool、target、result。按时间、客户端和目标对应 `result: "ok"`。路径可能随版本改变，原始审计含私人目标信息，不上传到仓库。
3. **当前内容**：`get_work` 对应文档的 updatedAt / `read_document` 的 revision 与写入相符，再回读实际内容。需要判断编辑内容正确时，与授权修改要求及原文备份对照。

HTTP 200 里完全可能包含 `result.isError: true`。一次写入成功可以包含后续另一目标等待授权的情况。网关成功次数也不等于章节数：同一章可能先改正文再改章卡，或同一目标多次写入。

## 5. 日常后台查看

网页任务先选择 **Task**，不要用 **Chat** 执行本项目的 DeepWrite 操作；在输入框通过 `@` 菜单点选 **DeepWrite 网页** 并确认应用标签。完整使用步骤见[注意事项](USAGE.md)。

不需要占用用户屏幕即可运行只读探针、统计日志、查应用审计及读取文档元数据。读取正文时保留在本机内存或授权的私有记录中，不把原文打印到公开报告。

需要网页证据时，再查看对应对话的步骤、授权卡或 Event Log。Developer Mode 面板消失不等于 MCP 进程退出，页面状态须和日志对应。不为检查而重复发送整份正式修改任务。

没有部署持续监控或定时任务时，不要说“仍在后台盯着”。一个统计命令结束后，只能报告它对应的检查时间和结果。
