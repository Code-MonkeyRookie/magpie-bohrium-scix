// 模型目录：官方 /scix/llm/models 的解析 + 离线兜底快照
import { CATALOG_PATH, CHAT_TAG, ORIGIN } from "./constants.mjs";
import { authHeaders } from "./protocol.mjs";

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
export function modelDef(entry) {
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

export function buildModelDefs() {
  return defsFromEntries(FALLBACK_MODELS);
}

// 官方 /scix/llm/models 的 data 数组 -> magpie 模型表（只要 visible 的，按 sortOrder 排）
export function modelsFromCatalog(data) {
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

// 用账号 token 拉官方目录；失败抛错，由调用方决定回退
export async function fetchCatalog(token, { signal } = {}) {
  const res = await fetch(`${ORIGIN}${CATALOG_PATH}?tag=${CHAT_TAG}`, {
    headers: authHeaders(token),
    signal,
  });
  if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
  const j = await res.json();
  const models = modelsFromCatalog(j?.data);
  if (!Object.keys(models).length) throw new Error("catalog empty");
  return models;
}
