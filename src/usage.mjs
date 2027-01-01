// 光子余额卡片 + brmToken 续期
import { INTEGRAL_PATH, ORIGIN, REFRESH_PATH } from "./constants.mjs";
import { authHeaders } from "./protocol.mjs";

export async function fetchIntegral(token, { signal } = {}) {
  const res = await fetch(ORIGIN + INTEGRAL_PATH, { headers: authHeaders(token), signal });
  if (!res.ok) throw new Error(`上游返回 HTTP ${res.status}`);
  const j = await res.json();
  const d = j?.data || {};
  const balance = Number(d.balance);
  if (!Number.isFinite(balance)) throw new Error("光子余额读取失败（响应里没有 balance）");
  return {
    balance,
    totalCost: Number(d.totalCost),
    totalExpired: Number(d.totalExpired),
  };
}

// 光子余额卡片（magpie auth.usage 的返回形状）
export function buildUsageCard({ balance, totalCost, totalExpired }, { actions } = {}) {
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
    actions,
  };
}

// POST refresh_token：换一个新的 90 天 JWT（旧 token 不会立刻失效）
export async function refreshToken(token, { signal } = {}) {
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
  return newToken;
}
