// magpie-bohrium-scix — Bohrium SciX 大模型光子通道的 Magpie / OpenCode provider 插件
//
// 登录：浏览器登录（手机号验证码 / 扫码）或粘贴 brmToken（90 天 JWT）。
// 请求：magpie 网关把各种 API 翻译成 OpenAI chat/completions，经本插件的 fetch 补上
//       X-Bohrium-Platform: web 和每次重新生成的 x-scix-execution，转发到上游 LLM 网关；
//       上游本来就返回 OpenAI 的 JSON / SSE，所以响应直接原样回去。
// 额度：account/user/integral 的光子余额（balance / totalCost / totalExpired）。
// 动作：额度卡片上一个「续期 brmToken」按钮（platform-gateway/account/refresh_token）。
// 模型：运行时读官方目录 /scix/llm/models?tag=…（每模型的 reasoning_efforts 思考档位、
//       context_window / max_output_tokens / usageMultiplier / input），离线用 FALLBACK_MODELS 兜底。
//
// 目录：
//   src/constants.mjs  上游地址与固定常量
//   src/protocol.mjs   请求体归一（transformBody / executionHeader / effort / authHeaders）
//   src/catalog.mjs    官方模型目录解析 + 离线兜底快照
//   src/upstream.mjs   fetch 包装（鉴权头 / x-scix-execution / UA 与 WAF）
//   src/login.mjs      浏览器登录（本地 HTTP + 官方登录页 iframe）
//   src/usage.mjs      光子余额卡片 + brmToken 续期
//   src/plugin.mjs     插件本体（config / auth / provider hooks）
//   test/unit.test.mjs 纯函数单测（bun test）

import { LLM_BASE, PROVIDER } from "./src/constants.mjs";
import { PhotonPlugin } from "./src/plugin.mjs";
import { buildModelDefs, FALLBACK_MODELS, modelsFromCatalog } from "./src/catalog.mjs";
import {
  executionHeader,
  lastUserText,
  normalizeEffort,
  transformBody,
} from "./src/protocol.mjs";
import { upstreamFetch } from "./src/upstream.mjs";
import { accountIdOf, startBrowserLogin } from "./src/login.mjs";

export { PROVIDER, LLM_BASE };
export { FALLBACK_MODELS, buildModelDefs, modelsFromCatalog };
export { PhotonPlugin };

// 测试/脚本可用
export const _internal = {
  buildModelDefs,
  transformBody,
  executionHeader,
  lastUserText,
  normalizeEffort,
  startBrowserLogin,
  accountIdOf,
  upstreamFetch,
  modelsFromCatalog,
  FALLBACK_MODELS,
  LLM_BASE,
  PROVIDER,
};

export default { id: PROVIDER, server: PhotonPlugin };
