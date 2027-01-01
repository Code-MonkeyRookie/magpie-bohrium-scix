// magpie 的 fetch 包装：补鉴权头 / x-scix-execution / 改请求体，再发给上游 LLM 网关
import { BROWSER_UA, CHAT_TAG } from "./constants.mjs";
import { executionHeader, lastUserText, makeTraceparent, transformBody } from "./protocol.mjs";

export async function upstreamFetch(token, input, init) {
  let url;
  const baseInit = init || {};
  if (typeof input === "string") url = input;
  else if (input instanceof URL) url = input.href;
  else if (input && typeof input === "object" && "url" in input) url = input.url;
  else url = String(input);

  const target = new URL(url);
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
      outBody = JSON.stringify(transformBody(payload));
    }
  }

  if (process.env.BOHRIUM_PLUGIN_DEBUG) {
    try {
      console.error(
        "bohrium-scix fetch:",
        (baseInit.method || "GET").toUpperCase(),
        target.toString(),
        JSON.stringify(
          Object.fromEntries(
            [...headers].map(([k, v]) => [k, k.toLowerCase() === "authorization" ? "Bearer ***" : v])
          )
        ),
        "bodyBytes=" + Buffer.byteLength(String(outBody || ""))
      );
    } catch {}
  }
  return fetch(target.toString(), { ...baseInit, headers, body: outBody });
}
