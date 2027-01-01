// 请求/响应协议工具：从 OpenAI chat/completions 去往上游要的样子
import { randomBytes, randomUUID } from "node:crypto";

export function contentText(content) {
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

export function lastUserText(messages) {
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

// 官方档位就是 low / high / max（app 里显示 低 / 高 / 最高），这里把各种叫法归一到这三个
export function normalizeEffort(v) {
  const raw = String(v ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw === "minimal" || raw === "low" || raw === "off" || raw === "none") return "low";
  if (raw === "max" || raw === "xhigh") return "max";
  return "high"; // medium / high / 其它
}

const STORE_ID = randomUUID();

// 每次请求一个全新的 x-scix-execution（base64url JSON）
export function executionHeader(question) {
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

export function makeTraceparent() {
  const trace = randomBytes(16).toString("hex");
  const span = randomBytes(8).toString("hex");
  return `00-${trace}-${span}-01`;
}

// 把网关翻译好的 OpenAI chat/completions 请求改成上游要的样子
export function transformBody(payload) {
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

// 调上游非 chat 接口（余额、目录）用的头
export function authHeaders(token, extra) {
  return {
    authorization: `Bearer ${token}`,
    "x-bohrium-platform": "web",
    accept: "application/json",
    ...(extra || {}),
  };
}
