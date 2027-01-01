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

import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";

export const PROVIDER = "bohrium-scix";
const ORIGIN = "https://www.bohrium.com";
const LLM_BASE = `${ORIGIN}/bohrapi/v1/sigma-search/api/v1/scix/llm`;
const CATALOG_PATH = "/bohrapi/v1/sigma-search/api/v1/scix/llm/models";
const CHAT_TAG = "shrimp-brain-v2";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const INTEGRAL_PATH = "/bohrapi/v1/account/user/integral";
const REFRESH_PATH = "/platform-gateway/v1/account/refresh_token";

// 官方模型目录的离线快照（2027-01-01 取，按官方 sortOrder 排）：visible 的 10 个模型
export const FALLBACK_MODELS = [
  { id: "fast", name: "快速", efforts: ["low"], context: 1000000, output: 384000, input: ["text", "image"], rate: 0.11 },
  { id: "dsflash-high", name: "DeepSeek V4.1 Flash 1214", efforts: ["low", "high", "max"], context: 1000000, output: 384000, input: ["text", "image"], rate: 0.11 },
  { id: "dspro-high", name: "DeepSeek V4 Pro", efforts: ["low", "high", "max"], context: 1000000, output: 384000, input: ["text"], rate: 0.5 },
  { id: "kimi-k3", name: "Kimi K3", efforts: ["low", "high", "max"], context: 1050000, output: 128000, input: ["text", "image"], rate: 2 },
  { id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", efforts: ["low", "high", "max"], context: 1000000, output: 131072, input: ["text", "image"], rate: 0.22 },
  { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", efforts: ["low", "high", "max"], context: 1000000, output: 128000, input: ["text", "image"], rate: 2 },
  { id: "glm-5.3f", name: "GLM-5.3-Flash", efforts: ["low", "high", "max"], context: 1000000, output: 131072, input: ["text", "image"], rate: 0.27 },
  { id: "glm-5.4", name: "GLM-5.4", efforts: ["low", "high", "max"], context: 1000000, output: 131072, input: ["text", "image"], rate: 2.48 },
  { id: "qwen4-max", name: "Qwen4-Max", efforts: ["low", "high", "max"], context: 1000000, output: 262144, input: ["text", "image"], rate: 1.26 },
  { id: "minimax-m4", name: "MiniMax M4", efforts: ["low", "high", "max"], context: 1000000, output: 262144, input: ["text", "image"], rate: 0.74 },
];

// 一条模型记录 -> magpie 的 Model 定义；variants 的 key 就是官方 reasoning_efforts（低/高/最高 对应 low/high/max）
function modelDef(entry) {
  const efforts = Array.isArray(entry.efforts) ? entry.efforts : [];
  const def = {
    id: entry.id,
    name: entry.name || entry.id,
    limit: { context: entry.context || 1000000, output: entry.output || 128000 },
    tool_call: true,
    modalities: { input: entry.input && entry.input.length ? entry.input : ["text"] },
  };
  if (efforts.length) {
    def.reasoning = true;
    const variants = {};
    for (const e of efforts) variants[e] = {};
    def.variants = variants;
  }
  if (typeof entry.rate === "number") {
    def.rate = entry.rate;
    def.tag = entry.rate + "x";
  }
  return def;
}

function defsFromEntries(entries) {
  const out = {};
  for (const e of entries) out[e.id] = modelDef(e);
  return out;
}

function buildModelDefs() {
  return defsFromEntries(FALLBACK_MODELS);
}

// 官方 /scix/llm/models 的 data 数组 -> magpie 模型表（只要 visible 的）
function modelsFromCatalog(data) {
  if (!Array.isArray(data)) return {};
  const entries = [];
  for (const m of data) {
    if (!m || !m.id) continue;
    const p = m.presentation || {};
    if (m.hidden === true || p.visible === false) continue;
    entries.push({
      id: m.id,
      name: p.name || m.name || m.id,
      efforts: Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts : [],
      context: m.context_window || 1000000,
      output: m.max_output_tokens || 128000,
      input: Array.isArray(m.input) ? m.input : ["text"],
      rate: typeof p.usageMultiplier === "number" ? p.usageMultiplier : undefined,
      sort: typeof p.sortOrder === "number" ? p.sortOrder : 9999,
    });
  }
  entries.sort((a, b) => a.sort - b.sort);
  return defsFromEntries(entries);
}

// --------------------------------------------------------------------------- //
// 请求体工具
// --------------------------------------------------------------------------- //
function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (typeof item === "string") parts.push(item);
      else if (item && typeof item === "object") {
        if ((item.type === "text" || item.type === "input_text") && typeof item.text === "string") {
          parts.push(item.text);
        }
      }
    }
    return parts.join("\n");
  }
  return "";
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "user") {
      const t = contentText(m.content).trim();
      if (t) return t;
    }
  }
  return "";
}

function normalizeEffort(v) {
  const raw = String(v ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw === "minimal" || raw === "low" || raw === "off" || raw === "none") return "low";
  if (raw === "max" || raw === "xhigh") return "max";
  return "high"; // medium / high / 其它
}

function executionHeader(question) {
  const now = new Date().toISOString(); // e.g. 2027-01-01T10:00:00.000Z
  const ctx = {
    version: 1,
    storeId: STORE_ID,
    rootSessionId: randomUUID(),
    sessionId: randomUUID(),
    callId: randomUUID(),
    purpose: "agent",
    scenario: "local_agent",
    recoveryAttempt: 0,
    rootRunId: randomUUID(),
    runId: randomUUID(),
    sessionCreatedAt: now,
    question: String(question || "").slice(0, 512),
  };
  return Buffer.from(JSON.stringify(ctx), "utf-8").toString("base64url");
}

const STORE_ID = randomUUID();

function makeTraceparent() {
  const trace = randomBytes(16).toString("hex");
  const span = randomBytes(8).toString("hex");
  return `00-${trace}-${span}-01`;
}

// 把网关翻译好的 OpenAI chat/completions 请求改成上游要的样子
function transformBody(payload) {
  const body = { ...payload };

  // 模型 key 就是官方模型 id（key == id），原样透传
  body.model = String(body.model || "");

  delete body.model_format;
  delete body.store;
  delete body.metadata;
  delete body.prompt_cache_key;
  delete body.stream_options;

  const effort = normalizeEffort(body.reasoning_effort ?? body.reasoningEffort);
  if (effort) body.reasoning_effort = effort;
  delete body.reasoningEffort;

  if (body.max_tokens == null && body.max_completion_tokens != null) {
    body.max_tokens = body.max_completion_tokens;
  }
  delete body.max_completion_tokens;

  return body;
}

// --------------------------------------------------------------------------- //
// fetch 包装
// --------------------------------------------------------------------------- //
async function upstreamFetch(token, input, init) {
  let url;
  let baseInit = init || {};
  if (typeof input === "string") url = input;
  else if (input instanceof URL) url = input.href;
  else if (input && typeof input === "object" && "url" in input) url = input.url;
  else url = String(input);

  let target = new URL(url);
  if (!target.searchParams.has("tag")) target.searchParams.set("tag", CHAT_TAG);

  // 读 body：init.body 一般是字符串；若给的是 Request 对象则读它的 body
  let rawBody = baseInit.body;
  if (rawBody == null && input && typeof input === "object" && typeof input.clone === "function") {
    try {
      rawBody = await input.clone().text();
    } catch {}
  }

  const headers = new Headers(
    baseInit.headers || (input && typeof input === "object" && input.headers) || undefined
  );
  headers.set("authorization", `Bearer ${token}`);
  headers.set("x-bohrium-platform", "web");
  headers.set("user-agent", BROWSER_UA); // 上游 WAF 会 405 掉 magpie/… 的 UA
  headers.set("traceparent", makeTraceparent());
  // magpie 加给插件的调用方头，不带给上游
  for (const k of [...headers.keys()]) {
    if (k.toLowerCase().startsWith("x-magpie-")) headers.delete(k);
  }
  headers.delete("content-length"); // body 变了，长度交给 fetch 自己算

  let outBody = rawBody;
  if (typeof rawBody === "string" && rawBody.length) {
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = null;
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const question = lastUserText(payload.messages);
      headers.set("x-scix-execution", executionHeader(question));
      const body = transformBody(payload);
      outBody = JSON.stringify(body);
    }
  }

  if (process.env.BOHRIUM_PLUGIN_DEBUG) {
    try {
      console.error(
        "bohrium-scix fetch:",
        (baseInit.method || "GET").toUpperCase(),
        target.toString(),
        JSON.stringify(Object.fromEntries([...headers].map(([k, v]) => [k, k.toLowerCase() === "authorization" ? "Bearer ***" : v]))),
        "bodyBytes=" + Buffer.byteLength(String(outBody || ""))
      );
    } catch {}
  }
  return fetch(target.toString(), { ...baseInit, headers, body: outBody });
}

function authHeaders(token, extra) {
  return {
    authorization: `Bearer ${token}`,
    "x-bohrium-platform": "web",
    accept: "application/json",
    ...(extra || {}),
  };
}

// --------------------------------------------------------------------------- //
// 浏览器登录（手机号验证码 / 扫码）：本地起一个小 HTTP 服务，页面的 iframe 嵌官方登录页，
// 登录成功后官方页 postMessage 回 token，接住后交给 magpie。
// --------------------------------------------------------------------------- //
const LOGIN_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>登录</title>
<style>
  html,body{margin:0;height:100%;font-family:system-ui,sans-serif}
  #tip{padding:8px 14px;background:#111827;color:#fff;font-size:13px}
  iframe{width:100%;height:calc(100% - 36px);border:0}
</style>
</head>
<body>
<div id="tip">正在加载登录页…（手机号验证码 / 扫码登录后会自动完成）</div>
<iframe id="f" allow="clipboard-write; clipboard-read"></iframe>
<script>
(function(){
  var q = new URLSearchParams({
    business: 'Bohrium', channel: 'scix-desktop', lang: 'zh-cn',
    parent_origin: location.origin, redirect: location.origin + '/',
    hls: '1', client_capabilities: 'edu_org_login,carsi_login', _t: String(Date.now())
  });
  document.getElementById('f').src = 'https://platform.bohrium.com/login?' + q.toString();
  function pick(d){
    if (!d || typeof d !== 'object') return '';
    var cands = [d.token, d.brmToken, d.access_token, d['test-brmToken'],
                 d.data && d.data.token, d.data && d.data.brmToken];
    for (var i = 0; i < cands.length; i++) {
      var v = cands[i];
      if (typeof v === 'string' && v.trim().length > 20) return v.trim();
    }
    return '';
  }
  window.addEventListener('message', function(ev){
    if (ev.origin !== 'https://platform.bohrium.com') return;
    var t = pick(ev.data);
    if (!t) return;
    document.getElementById('tip').textContent = '登录成功，正在写入 Magpie…';
    fetch('/token', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({token: t})})
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (j && j.ok) document.body.innerHTML = '<h2 style="padding:24px">✓ 登录成功，可以把这个页面关掉了</h2>';
      });
  });
})();
</script>
</body>
</html>`;

function startBrowserLogin() {
  return new Promise((resolve, reject) => {
    let settle;
    const tokenPromise = new Promise((res) => { settle = res; });
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && u.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(LOGIN_PAGE_HTML);
        return;
      }
      if (req.method === "POST" && u.pathname === "/token") {
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 100000) req.destroy();
        });
        req.on("end", () => {
          let tok = "";
          try { tok = String(JSON.parse(body)?.token || "").trim(); } catch {}
          if (tok.length < 20) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          settle(tok);
        });
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: "http://127.0.0.1:" + port + "/",
        waitToken: () => tokenPromise,
        close: () => { try { server.close(); } catch {} },
      });
    });
  });
}

function accountIdOf(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return undefined;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const id = payload?.identity?.userId ?? payload?.identity?.bizUserId ?? payload?.userId;
    if (id != null && String(id).trim()) return String(id).trim();
  } catch {}
  return undefined;
}

// --------------------------------------------------------------------------- //
// 插件
// --------------------------------------------------------------------------- //
const PhotonPlugin = async ({ client, magpie } = {}) => ({
  // 未登录前先声明 provider 与默认模型
  config: async (cfg) => {
    cfg.provider ??= {};
    cfg.provider[PROVIDER] ??= {
      name: "Bohrium SciX",
      npm: "@ai-sdk/openai-compatible",
      api: LLM_BASE,
      models: buildModelDefs(),
    };
  },

  auth: {
    provider: PROVIDER,
    methods: [
      {
        type: "oauth",
        label: "浏览器登录（手机号验证码 / 扫码）",
        async authorize() {
          const login = await startBrowserLogin();
          return {
            url: login.url,
            instructions: "在弹出的页面里用手机号验证码或扫码登录 Bohrium，登录成功后会自动完成。",
            method: "auto",
            async callback() {
              try {
                const token = await login.waitToken();
                const accountId = accountIdOf(token);
                return {
                  type: "success",
                  access: token,
                  refresh: "",
                  ...(accountId ? { accountId } : {}),
                  metadata: { source: "browser" },
                };
              } finally {
                login.close();
              }
            },
          };
        },
      },
      {
        type: "api",
        label: "Bohrium brmToken",
        placeholder: "浏览器 cookie 里的 brmToken（eyJhbGciOi…）",
      },
    ],

    async loader(getAuth) {
      const auth = await getAuth();
      const token = auth?.key || auth?.access || "";
      if (!token) return {};
      return {
        baseURL: LLM_BASE,
        apiKey: token,
        fetch: (input, init) => upstreamFetch(token, input, init),
      };
    },

    // 光子余额卡片
    async usage(getAuth) {
      const auth = await getAuth();
      const token = auth?.key || auth?.access || "";
      if (!token) return { error: "还没有登录（brmToken）", windows: [] };
      try {
        const res = await fetch(ORIGIN + INTEGRAL_PATH, {
          headers: authHeaders(token),
        });
        if (!res.ok) {
          return { error: `上游返回 HTTP ${res.status}`, windows: [] };
        }
        const j = await res.json();
        const d = j?.data || {};
        const balance = Number(d.balance);
        const totalCost = Number(d.totalCost);
        const totalExpired = Number(d.totalExpired);
        if (!Number.isFinite(balance)) {
          return { error: "光子余额读取失败（响应里没有 balance）", windows: [] };
        }
        const win = {
          name: "光子余额",
          balance, // 预付钱包口径：magpie 用它来比较账号、判断用尽
          unit: "光子",
          balanceText: balance.toLocaleString("en-US"),
          display: `已用 ${Number.isFinite(totalCost) ? totalCost : "?"} · 已过期 ${
            Number.isFinite(totalExpired) ? totalExpired : "?"
          }`,
        };
        return {
          plan: "光子",
          windows: [win],
          actions: magpie?.cardActions
            ? [{ id: "refresh-token", label: "续期 brmToken（90 天）" }]
            : undefined,
        };
      } catch (e) {
        return { error: `读取光子余额失败: ${e?.message || e}`, windows: [] };
      }
    },

    // 卡片按钮：续期 brmToken（POST refresh_token，新 90 天 JWT；旧 token 不会立刻失效）
    async action(getAuth, provider, { id, signal } = {}) {
      if (id !== "refresh-token") throw new Error(`未知操作: ${id}`);
      const auth = await getAuth();
      const token = auth?.key || auth?.access || "";
      if (!token) throw new Error("还没有登录（brmToken）");
      const res = await fetch(ORIGIN + REFRESH_PATH, {
        method: "POST",
        headers: authHeaders(token, { "content-type": "application/json" }),
        body: JSON.stringify({ businessLine: "bohrium", token }),
        signal,
      });
      let j = null;
      try {
        j = await res.json();
      } catch {}
      const newToken = j?.data?.token;
      if (!res.ok || !newToken) {
        throw new Error(j?.error?.message || j?.message || `续期失败 HTTP ${res.status}`);
      }
      if (client?.auth?.set) {
        await client.auth.set({
          path: { id: PROVIDER },
          body: { ...auth, type: "api", key: newToken },
        });
      }
      return { message: "brmToken 已续期（新的 90 天）" };
    },
  },

  // 账号级模型目录：拿官方 /scix/llm/models 刷新（含 reasoning_efforts / 倍率 / 上下文）；失败就用 config 里的兜底
  provider: {
    id: PROVIDER,
    async models(provider, { auth } = {}) {
      const fallback = provider?.models || buildModelDefs();
      const token = auth?.key || auth?.access || "";
      if (!token) return fallback;
      try {
        const res = await fetch(`${ORIGIN}${CATALOG_PATH}?tag=${CHAT_TAG}`, { headers: authHeaders(token) });
        if (!res.ok) return fallback;
        const j = await res.json();
        const models = modelsFromCatalog(j?.data);
        return Object.keys(models).length ? models : fallback;
      } catch {
        return fallback;
      }
    },
  },
});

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
