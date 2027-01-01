// 插件本体：把各模块拼成 magpie 插件（config / auth / provider 三个 hook 组）
import { LLM_BASE, PROVIDER } from "./constants.mjs";
import { buildModelDefs, fetchCatalog } from "./catalog.mjs";
import { upstreamFetch } from "./upstream.mjs";
import { accountIdOf, resolveAccount, startBrowserLogin } from "./login.mjs";
import { buildUsageCard, fetchIntegral, refreshToken } from "./usage.mjs";

export const PhotonPlugin = async ({ client, magpie } = {}) => ({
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
                const { accountId, uid } = await resolveAccount(token);
                return {
                  type: "success",
                  access: token,
                  refresh: "",
                  accountId,
                  ...(uid ? { uid } : {}),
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
        // 粘贴 brmToken：用带 prompts 的 oauth 方式收 token，这样能校验 token 并把账号名设成 nickname
        // （type:"api" 的 authorize 拿不到用户输入的 key，没有 accountId 时 magpie 只能显示 "API key …末4位"）
        type: "oauth",
        label: "Bohrium brmToken（粘贴）",
        prompts: [
          {
            type: "password",
            key: "token",
            message: "粘贴 brmToken（F12 → Application → Cookies → www.bohrium.com → brmToken 的 Value）",
            placeholder: "eyJhbGciOi…",
          },
        ],
        async authorize(inputs) {
          const token = String(inputs?.token || "").trim();
          return {
            url: "",
            method: "auto",
            instructions: "粘贴 brmToken 后继续，校验通过会自动完成。",
            async callback() {
              if (!token) return { type: "failed", error: "没填 brmToken" };
              const { accountId, uid, info } = await resolveAccount(token);
              if (!info && !accountIdOf(token)) {
                return { type: "failed", error: "brmToken 无效或已过期（读不到账号信息）" };
              }
              return {
                type: "success",
                key: token,
                access: token,
                refresh: "",
                accountId,
                ...(uid ? { uid } : {}),
                metadata: { source: "token" },
              };
            },
          };
        },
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
        const info = await fetchIntegral(token);
        const actions = magpie?.cardActions
          ? [{ id: "refresh-token", label: "续期 brmToken（90 天）" }]
          : undefined;
        return buildUsageCard(info, { actions });
      } catch (e) {
        return { error: `读取光子余额失败: ${e?.message || e}`, windows: [] };
      }
    },

    // 卡片按钮：续期 brmToken（新 90 天 JWT；旧 token 不会立刻失效）
    async action(getAuth, provider, { id, signal } = {}) {
      if (id !== "refresh-token") throw new Error(`未知操作: ${id}`);
      const auth = await getAuth();
      const token = auth?.key || auth?.access || "";
      if (!token) throw new Error("还没有登录（brmToken）");
      const newToken = await refreshToken(token, { signal });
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
        return await fetchCatalog(token);
      } catch {
        return fallback;
      }
    },
  },
});
