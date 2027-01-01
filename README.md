# magpie-bohrium-scix

把 **玻尔 · 科学空间（Bohrium SciX）的大模型光子通道** 接进 [magpie](https://github.com/yetone/magpie) 的 provider 插件（OpenCode 插件规范）。

- 登录：两种方式 —— ① 浏览器登录（手机号验证码 / 扫码，官方登录页 iframe）；② 粘贴 `brmToken`（90 天 JWT）
- 模型：7 个（DeepSeek / Kimi / GLM / Qwen，见下表），都带思考档位 `low / high / max`
- 额度卡片：光子余额（`balance` / 已用 / 已过期）
- 卡片按钮：`续期 brmToken（90 天）`（调 `platform-gateway/account/refresh_token`，新 JWT 直接写回登录态）

## 文件

| 文件 | 说明 |
|---|---|
| `index.mjs` | 插件本体（默认导出 `{ id, server }`） |
| `package.json` | npm 包描述 + `magpie` 字段（名称、摘要、`maxConcurrency`） |
| `README.md` | 本文件 |
| `LICENSE` | MIT |

## 安装 / 登录

在 magpie 里：

```
# app：Plugins → Add a plugin → 填这个文件夹路径
# 或命令行：
magpie plugin add ./bohrium-magpie
magpie plugin login bohrium-scix
magpie provider test bohrium-scix     # 冒烟：跑一条最小的 chat 请求
magpie quota                          # 看光子余额卡片
```

`plugin login` 会问登录方式（app 里是两个按钮）：

1. **浏览器登录（手机号验证码 / 扫码）** —— 推荐。magpie 会打开 `http://127.0.0.1:<随机端口>/`，页面里 iframe 嵌
   `https://platform.bohrium.com/login?business=Bohrium&channel=scix-desktop&lang=zh-cn&parent_origin=…&redirect=…&hls=1`，
   在官方登录页里用**手机号 + 验证码**（或扫码 / 邮箱）登录；官方页 postMessage 回 token，页面 POST 给本地服务，自动写入登录态。
2. **Bohrium brmToken** —— 粘贴 brmToken（浏览器 F12 → `document.cookie` 里的 `brmToken=…`，或 `bohrium-proxy/config.json` 的 `bohrium_token`）。

登录后模型在 agent 里叫 `bohrium-scix/<模型名>`，例如：

```
magpie claude bohrium-scix/deepseek-v4.1-flash
```

## 模型

| 对外名 | 上游 id | 上下文 | 输出上限 | 光子倍率 | 收图 |
|---|---|---:|---:|---:|---|
| `deepseek-v4.1-flash` | `dsflash-high` | 1,000,000 | 384,000 | 0.11 | ✅ |
| `deepseek-v4-pro` | `dspro-high` | 1,000,000 | 384,000 | 0.5 | ❌ |
| `kimi-k3` | `kimi-k3` | 1,050,000 | 128,000 | 2 | ✅ |
| `kimi-k3.1-pro` | `kimi-k3.1-pro` | 1,000,000 | 128,000 | 2 | ✅ |
| `glm-5.4` | `glm-5.4` | 1,000,000 | 131,072 | 2.48 | ✅ |
| `glm-5.3-flash` | `glm-5.3f` | 1,000,000 | 131,072 | 0.27 | ✅ |
| `qwen4-max` | `qwen4-max` | 1,000,000 | 262,144 | 1.26 | ✅ |

每个模型声明 `variants: { low, high, max }`（上游的 `reasoning_effort` 取值），`rate` 是光子倍率，`tag` 是倍率标签。

## 插件做的事

1. `config` hook 声明 provider `bohrium-scix`（`npm: @ai-sdk/openai-compatible`，OpenAI chat/completions）。
2. `auth.methods`：两个登录方式 —— `oauth` 浏览器登录（本机 iframe 桥接官方登录页）、`api` 粘贴 brmToken。
3. `auth.loader().fetch` 把 magpie 翻译好的请求改一下再发上游：
   - URL 补 `?tag=shrimp-brain-v2`；基址 `https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm`
   - 头补 `Authorization: Bearer <brmToken>`、`X-Bohrium-Platform: web`、`traceparent`
   - 每次请求重新生成 `x-scix-execution`（base64url JSON：version / storeId / rootSessionId / sessionId / callId / purpose=agent / scenario=local_agent / recoveryAttempt / rootRunId / runId / sessionCreatedAt / question=最后一条 user 文本前 512 字）
   - 请求体：`model` 用上游 id；`reasoning_effort` 归一化成 `low|high|max`；`max_completion_tokens` → `max_tokens`；删 `store / metadata / prompt_cache_key / stream_options / model_format`
   - `User-Agent` 改成浏览器 UA —— **必须**：玻尔的阿里云 WAF 会对 `magpie/0.1.8191` 这类 UA 直接 405（实测），顺手把 magpie 的 `x-magpie-caller-*` 头也去掉
   - 响应不动：上游本来就是 OpenAI 的 JSON / SSE（含 `reasoning_content`、`usage`、`[DONE]`），直接透传
4. `auth.methods[0]`（oauth，浏览器登录）：`authorize()` 起一个 `127.0.0.1` 随机端口的本地 HTTP 服务，返回页面 URL；页面里 iframe 嵌官方 `platform.bohrium.com/login`，监听 `message` 事件（只认 `https://platform.bohrium.com` 的 origin），拿到 token 后 `POST /token` 回本地服务，`callback()` 以 `{type:"success", access: token, accountId: userId}` 结束
5. `auth.usage`：`GET /bohrapi/v1/account/user/integral` → 光子余额卡片（`balance` 预付钱包口径 + `balanceText` + 已用/已过期）
6. `auth.action`：`refresh-token` 按钮 → `POST /platform-gateway/v1/account/refresh_token`（`{businessLine:"bohrium", token}`）→ 新 token 用 `client.auth.set` 写回

## 实测记录（2027-01-01，magpie 0.1.8191，Linux CLI，沙箱 HOME）

```
magpie plugin add ./bohrium-magpie          ✓ added
magpie plugin login bohrium-scix            ✓ signed in to Bohrium SciX
magpie provider test bohrium-scix           ✓ chat 1639 ms · glm-5.3-flash
magpie provider test bohrium-scix deepseek-v4.1-flash   ✓ chat 777 ms
magpie quota                                bohrium-scix · 光子 · 光子余额 <余额> · ▸ 续期 brmToken（90 天）
magpie quota action bohrium-scix refresh-token          ✓ brmToken 已续期（新的 90 天）
magpie plugin login bohrium-scix（选 1 浏览器登录）         打印 http://127.0.0.1:<port>/ → 页面 iframe 载入官方登录页 → POST token 后 ✓ signed in
```

浏览器登录方式还用无头 Chromium（CDP）确认过：本地页面的 iframe target 是
`https://platform.bohrium.com/login?business=Bohrium&channel=scix-desktop&parent_origin=http://127.0.0.1:<port>&redirect=…`，
里面还载入了微信扫码的 iframe（`open.weixin.qq.com/connect/qrconnect…`）——说明官方登录页（手机号/扫码/邮箱）在 iframe 里是能正常渲染的。
真收短信验证码这一步没法在沙箱里替你做；用 CLI 打了同一个接口，`POST /token` 后 magpie 报 `✓ signed in to Bohrium SciX`，账号名变成账号的 userId。

网关端到端（`magpie serve`，`MAGPIE_ADDR=127.0.0.1:3499`）：

- `POST /v1/chat/completions` 非流式 → 200，`model: bohrium-scix/deepseek-v4.1-flash`，内容“通了”
- 流式 → 正常 SSE（`reasoning_content` 增量、`usage`）
- `POST /v1/messages`（Anthropic 协议）→ 200，`thinking` + `text` 都有（magpie 负责翻译）

踩过的坑：通过 magpie 网关发请求时，插件的 `fetch` 收到 `user-agent: magpie/0.1.8191` 和 `x-magpie-caller-*` 头，玻尔 WAF 直接回 405（`_waf_…` 挑战页）；改成浏览器 UA 并删掉 `x-magpie-*` 头后 200。

## 未做 / 限制

- 手机号验证码/扫码登录靠的是官方登录页的 iframe + postMessage，官方改登录页就得跟着改
- token 续期只有额度卡片按钮（没做定时自动续期）
- 模型写死 7 个（上游加新模型要改 `MODELS`）
- 没发布到 npm / GitHub（要进 Discover 需建仓库并打 `magpie-plugin` topic）
- 没做 check-in / 每日任务

## 调试

`BOHRIUM_PLUGIN_DEBUG=1` 时，插件会在 stderr（magpie 日志里的 `plugin:` 行）打印每次 fetch 的 method / URL / 头（authorization 打码）/ body 大小。

## 注意

- 走的是「科学空间 App 侧」光子通道（按倍率扣光子），不是官方 `open.bohrium.com` 模型网关（那个扣人民币余额、要 `cpa_` AccessKey）。
- 协议是逆向得到的，官方改版可能失效；别高频刷，注意账号条款风险。
- `brmToken` 90 天过期；额度卡片上的「续期 brmToken」按钮点一下即可（也可在 `bohrium-proxy` 里 `--refresh`）。
