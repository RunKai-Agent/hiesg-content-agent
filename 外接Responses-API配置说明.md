# 外接 Responses API 配置说明

## 当前已配置值

| 软件设置 | 值 |
|---|---|
| 服务商 | 外接 OpenAI 兼容 API |
| Base URL | `https://api.kensoft.top/` |
| 实际文本/生图端点 | `https://api.kensoft.top/v1/responses` |
| 模型 | `gpt-5.5` |
| 推理强度 | `xhigh` |
| 网络模式 | 自动：本机代理离线时改用直连 |
| 服务端响应存储 | 禁用，发送 `store: false` |

`review_model`、`network_access`、`windows_wsl_setup_acknowledged` 和 `[features].goals` 属于 Codex 客户端配置，不是本 PyQt 软件调用 Responses API 所需参数，因此没有复制进软件请求。

## 安全录入新 Key

你曾把 Key 粘贴到对话中，该 Key 应视为已暴露。请先到服务商控制台撤销它并创建新 Key，然后：

1. 双击 `HiESG-AutoFill.exe`。
2. 打开“API生成”，确认服务商和 Base URL。
3. 在 API Key 输入框粘贴**新 Key**。
4. 点击“安全保存API配置”。

Key 不写入 `api-settings.json`、请求 JSON 或日志；它保存在 Windows 凭据库的 `HiESG-AutoFill/API/api.kensoft.top` 项。外接模式不会读取系统中的 `OPENAI_API_KEY`，防止官方 Key 被误发给第三方。

## 三步验证

1. 点击“测试API连接（1次小额文本调用）”。成功表示鉴权、模型和 Responses 文本调用可用。
2. 在“对话与生图”输入“只回复：连接成功”，点击“发送对话”。
3. 图片质量选“低”，输入一个无具体企业数据的简单流程图要求，点击“生成/修改图片”。

若本机设置了 `HTTP_PROXY`/`HTTPS_PROXY`，软件会先检查本地代理端口。端口在线时使用代理；出现 `ECONNREFUSED 127.0.0.1` 时自动移除 API 子进程的代理变量并直连。也可以在“网络模式”中手动选择“强制直连”或“始终使用环境代理”。

文本成功不等于生图成功。外接服务必须实际支持 Responses API 的 `image_generation` 工具，并允许所选模型调用该工具。

## `store=false` 的实现

- 每次请求都发送 `store: false`；
- 不发送 `previous_response_id`；
- 最近 20 条对话由软件本机加入下一次请求；
- 修改图片时，上一张本地 PNG 会作为 `input_image` 重新加入请求；
- 点击“新对话”、切换服务商或修改 Base URL 会清空这段本机上下文。

这降低了对服务端会话保存的依赖，但历史消息与图片会重复计入后续请求输入，调用成本和耗时可能随对话增长。

## 日志定位

每次诊断、对话、初稿生成和生图都会在 `gui-logs` 产生时间戳日志。日志记录端点路径、HTTP 状态和处理建议，不记录完整 API Key 或 Authorization 请求头。
# 对话模型与图片模型

新版将两类模型明确分开：

- 对话和填报初稿使用 Responses API，对应“对话模型”；
- `gpt-image-2` 等图片专用模型使用 `/v1/images/generations`，对应“图片模型”；已有图片修改使用 `/v1/images/edits`。

点击“测试API连接并刷新真实模型”后，软件按服务商 `/v1/models` 的实际返回值分类。若只返回 `gpt-image-2`，说明当前密钥可以生图，但没有普通对话能力；不能用本地填写的 `gpt-5.5` 绕过服务商的账户分组限制。
