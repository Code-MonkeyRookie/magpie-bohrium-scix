// 浏览器登录（手机号验证码 / 扫码）：本地起一个小 HTTP 服务，页面的 iframe 嵌官方登录页，
// 登录成功后官方页 postMessage 回 token，接住后交给 magpie。
import http from "node:http";
import { ACCOUNT_INFO_PATH, ORIGIN } from "./constants.mjs";
import { authHeaders } from "./protocol.mjs";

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

export function startBrowserLogin() {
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

// 从 brmToken（JWT）payload 里取 userId，给 magpie 当 accountId
export function accountIdOf(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return undefined;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const id = payload?.identity?.userId ?? payload?.identity?.bizUserId ?? payload?.userId;
    if (id != null && String(id).trim()) return String(id).trim();
  } catch {}
  return undefined;
}

// 读账号资料（/account/info）：userId / userName / email / phone 等
export async function fetchAccountInfo(token, { signal } = {}) {
  try {
    const res = await fetch(ORIGIN + ACCOUNT_INFO_PATH, { headers: authHeaders(token), signal });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.data || null;
  } catch {
    return null;
  }
}

// 账号显示名：优先 userName（bohrXXXX），其次 email / 打码手机号，最后 JWT 里的 userId
export function displayName(info, token) {
  const name = String(info?.userName || info?.userNameEn || info?.email || "").trim();
  if (name) return name;
  const phone = String(info?.phone || "").trim();
  if (phone.length >= 7) return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
  return accountIdOf(token) || "bohrium";
}

// 登录完成 / 读取账号时用：accountId 给人看（userName），uid 给 magpie 认账号（稳定的 userId）
export async function resolveAccount(token, { signal } = {}) {
  const info = await fetchAccountInfo(token, { signal });
  const uid = String(info?.userId ?? accountIdOf(token) ?? "").trim() || undefined;
  return { accountId: displayName(info, token), uid, info };
}
