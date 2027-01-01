import { describe, expect, test } from "bun:test";
import plugin, { _internal, PROVIDER } from "../index.mjs";
import { buildModelDefs, FALLBACK_MODELS, modelsFromCatalog } from "../src/catalog.mjs";
import { executionHeader, lastUserText, normalizeEffort, transformBody } from "../src/protocol.mjs";
import { buildUsageCard } from "../src/usage.mjs";
import { accountIdOf, displayName, resolveAccount, startBrowserLogin } from "../src/login.mjs";
import { upstreamFetch } from "../src/upstream.mjs";

const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf-8").toString("base64url");

describe("catalog", () => {
  test("FALLBACK_MODELS 有 10 个 visible 模型，id 不重复，都有思考档位", () => {
    expect(FALLBACK_MODELS).toHaveLength(10);
    expect(new Set(FALLBACK_MODELS.map((m) => m.id)).size).toBe(10);
    for (const m of FALLBACK_MODELS) expect(m.efforts.length).toBeGreaterThan(0);
    expect(buildModelDefs()["dsflash-high"].variants).toEqual({ low: {}, high: {}, max: {} });
    expect(buildModelDefs().fast.variants).toEqual({ low: {} });
  });

  test("modelsFromCatalog：只留 visible、按 sortOrder 排序、variants 取官方 reasoning_efforts", () => {
    const data = [
      {
        id: "late",
        hidden: false,
        reasoning_efforts: ["low", "high", "max"],
        context_window: 1000,
        max_output_tokens: 100,
        input: ["text"],
        presentation: { visible: true, name: "Late", sortOrder: 2, usageMultiplier: 2 },
      },
      {
        id: "hidden-model",
        hidden: true,
        reasoning_efforts: ["low"],
        presentation: { visible: true, name: "Hidden", sortOrder: 1 },
      },
      {
        id: "invisible",
        hidden: false,
        presentation: { visible: false, name: "Invisible", sortOrder: 0 },
      },
      {
        id: "early",
        hidden: false,
        reasoning_efforts: ["low"],
        context_window: 500,
        max_output_tokens: 50,
        input: ["text", "image"],
        presentation: { visible: true, name: "Early", sortOrder: 1, usageMultiplier: 0.11 },
      },
    ];
    const models = modelsFromCatalog(data);
    expect(Object.keys(models)).toEqual(["early", "late"]);
    expect(models.early.limit).toEqual({ context: 500, output: 50 });
    expect(models.early.rate).toBe(0.11);
    expect(models.early.tag).toBe("0.11x");
    expect(models.early.modalities.input).toEqual(["text", "image"]);
    expect(models.early.variants).toEqual({ low: {} });
    expect(Object.keys(models.late.variants)).toEqual(["low", "high", "max"]);
    expect(modelsFromCatalog(null)).toEqual({});
  });
});

describe("protocol", () => {
  test("normalizeEffort 归一到 low / high / max", () => {
    expect(normalizeEffort("minimal")).toBe("low");
    expect(normalizeEffort("LOW")).toBe("low");
    expect(normalizeEffort("medium")).toBe("high");
    expect(normalizeEffort("high")).toBe("high");
    expect(normalizeEffort("xhigh")).toBe("max");
    expect(normalizeEffort("max")).toBe("max");
    expect(normalizeEffort("")).toBe("");
    expect(normalizeEffort(undefined)).toBe("");
  });

  test("transformBody 清洗字段、换算 max_tokens、归一 reasoning_effort", () => {
    const out = transformBody({
      model: "dsflash-high",
      messages: [{ role: "user", content: "hi" }],
      store: true,
      metadata: { a: 1 },
      prompt_cache_key: "k",
      stream_options: { include_usage: true },
      model_format: "x",
      max_completion_tokens: 128,
      reasoningEffort: "xhigh",
    });
    expect(out.model).toBe("dsflash-high");
    expect(out.max_tokens).toBe(128);
    expect("max_completion_tokens" in out).toBe(false);
    expect("store" in out).toBe(false);
    expect("metadata" in out).toBe(false);
    expect("prompt_cache_key" in out).toBe(false);
    expect("stream_options" in out).toBe(false);
    expect("model_format" in out).toBe(false);
    expect(out.reasoning_effort).toBe("max");
    expect("reasoningEffort" in out).toBe(false);
    // 已有 max_tokens 时不覆盖
    expect(transformBody({ max_tokens: 8, max_completion_tokens: 128 }).max_tokens).toBe(8);
  });

  test("lastUserText 取最后一条非空 user 文本（兼容 content 数组）", () => {
    const msgs = [
      { role: "user", content: "first" },
      { role: "assistant", content: "ignored" },
      { role: "user", content: [{ type: "text", text: "hello" }, { type: "image_url", image_url: {} }, { type: "text", text: "world" }] },
      { role: "user", content: "" },
    ];
    expect(lastUserText(msgs)).toBe("hello\nworld");
    expect(lastUserText(null)).toBe("");
  });

  test("executionHeader 是 base64url JSON，每次新生成会话/调用 id，question 截 512", () => {
    const h1 = executionHeader("x".repeat(600));
    const h2 = executionHeader("q2");
    const ctx1 = JSON.parse(Buffer.from(h1, "base64url").toString("utf8"));
    const ctx2 = JSON.parse(Buffer.from(h2, "base64url").toString("utf8"));
    expect(ctx1.version).toBe(1);
    expect(ctx1.purpose).toBe("agent");
    expect(ctx1.scenario).toBe("local_agent");
    expect(ctx1.question.length).toBe(512);
    expect(ctx1.storeId).toBe(ctx2.storeId);
    expect(ctx1.sessionId).not.toBe(ctx2.sessionId);
    expect(ctx1.callId).not.toBe(ctx2.callId);
    for (const k of ["rootSessionId", "sessionId", "callId", "rootRunId", "runId", "storeId"]) {
      expect(typeof ctx1[k]).toBe("string");
    }
  });
});

describe("usage", () => {
  test("buildUsageCard 给出 balance / display / actions", () => {
    const card = buildUsageCard(
      { balance: 1234, totalCost: 56, totalExpired: 7 },
      { actions: [{ id: "refresh-token", label: "续期 brmToken（90 天）" }] }
    );
    expect(card.plan).toBe("光子");
    expect(card.windows[0].balance).toBe(1234);
    expect(card.windows[0].balanceText).toBe("1,234");
    expect(card.windows[0].display).toBe("已用 56 · 已过期 7");
    expect(card.actions[0].id).toBe("refresh-token");
  });
});

describe("login", () => {
  test("accountIdOf 从 JWT payload 读 identity.userId", () => {
    const jwt = `${b64({ alg: "RS256" })}.${b64({ identity: { userId: 12345 } })}.sig`;
    expect(accountIdOf(jwt)).toBe("12345");
    expect(accountIdOf("not-a-jwt")).toBeUndefined();
  });

  test("displayName：userName > email > 打码手机号 > JWT userId", () => {
    const jwt = `${b64({ alg: "RS256" })}.${b64({ identity: { userId: 12345 } })}.sig`;
    expect(displayName({ userName: "bohrTEST", email: "a@b.c" }, jwt)).toBe("bohrTEST");
    expect(displayName({ email: "a@b.c" }, jwt)).toBe("a@b.c");
    expect(displayName({ phone: "13800138000" }, jwt)).toBe("138****8000");
    expect(displayName({}, jwt)).toBe("12345");
    expect(displayName(null, "not-a-jwt")).toBe("bohrium");
  });

  test("resolveAccount：accountId 用 userName，uid 用 /account/info 的 userId", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 0, data: { userId: 12345, userName: "bohrTEST", email: "" } }), { status: 200 });
    try {
      const r = await resolveAccount("tok");
      expect(r.accountId).toBe("bohrTEST");
      expect(r.uid).toBe("12345");
      expect(r.info.userName).toBe("bohrTEST");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("startBrowserLogin：本地页含登录 iframe，POST /token 后 waitToken resolve", async () => {
    const login = await startBrowserLogin();
    try {
      const page = await fetch(login.url);
      const html = await page.text();
      expect(html).toContain("https://platform.bohrium.com/login?");
      // 太短的 token 被拒
      const bad = await fetch(login.url + "token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "short" }),
      });
      expect(bad.status).toBe(400);
      // 合法长度 token 接受并 resolve
      const token = "t".repeat(32);
      const ok = await fetch(login.url + "token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(ok.status).toBe(200);
      expect(await login.waitToken()).toBe(token);
    } finally {
      login.close();
    }
  });
});

describe("upstreamFetch", () => {
  test("补头、造 x-scix-execution、洗 body、透传 tag", async () => {
    const realFetch = globalThis.fetch;
    let captured = null;
    globalThis.fetch = async (url, init) => {
      captured = { url, init };
      return new Response('{"ok":true}', { status: 200 });
    };
    try {
      await upstreamFetch("tok-123", "https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-magpie-caller": "magpie/0.1.8191" },
        body: JSON.stringify({
          model: "dsflash-high",
          messages: [{ role: "user", content: "ping" }],
          store: true,
          max_completion_tokens: 64,
          reasoning_effort: "high",
        }),
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(captured.url).toContain("tag=shrimp-brain-v2");
    const h = captured.init.headers;
    expect(h.get("authorization")).toBe("Bearer tok-123");
    expect(h.get("x-bohrium-platform")).toBe("web");
    expect(h.get("x-magpie-caller")).toBeNull();
    expect(h.get("user-agent")).toContain("Mozilla/5.0");
    expect(h.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const exec = JSON.parse(Buffer.from(h.get("x-scix-execution"), "base64url").toString("utf8"));
    expect(exec.question).toBe("ping");
    const body = JSON.parse(captured.init.body);
    expect(body.model).toBe("dsflash-high");
    expect(body.max_tokens).toBe(64);
    expect(body.reasoning_effort).toBe("high");
    expect(body.store).toBeUndefined();
  });
});

describe("plugin entry", () => {
  test("默认导出形状 + config hook 声明 provider", async () => {
    expect(plugin.id).toBe(PROVIDER);
    expect(plugin.id).toBe("bohrium-scix");
    const srv = await plugin.server({});
    expect(srv.auth.methods.length).toBe(2);
    // 粘贴 brmToken 的登录方式是带 prompts 的 oauth（type:"api" 的 authorize 拿不到输入的 key）
    expect(srv.auth.methods[1].type).toBe("oauth");
    expect(srv.auth.methods[1].prompts[0].key).toBe("token");
    expect(srv.auth.methods[1].prompts[0].type).toBe("password");
    const cfg = {};
    await srv.config(cfg);
    const p = cfg.provider[PROVIDER];
    expect(p.name).toBe("Bohrium SciX");
    expect(p.npm).toBe("@ai-sdk/openai-compatible");
    expect(Object.keys(p.models).length).toBe(10);
    // 没 token 时 provider.models 返回兜底
    const models = await srv.provider.models({ models: p.models }, { auth: {} });
    expect(Object.keys(models).length).toBe(10);
    // _internal 还保留脚本用的入口
    expect(typeof _internal.transformBody).toBe("function");
  });
});
