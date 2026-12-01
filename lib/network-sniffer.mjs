// 苍蓝星瞳 · CDP Network 状态码嗅探兜底（Wave 2 P1 · 借鉴 Gemini-API / Chrome DevTools MCP）
export function attachGeminiNetworkSniffer(cdp) {
  const events = [];
  let rateLimited = false;
  let authError = false;

  const handler = (params) => {
    const resp = params?.response || {};
    const url = String(resp.url || "");
    const status = Number(resp.status || 0);
    if (!/StreamGenerate|batchexecute/i.test(url)) return;
    events.push({ ts: Date.now(), url: url.slice(0, 160), status });
    if (events.length > 30) events.shift();
    if (status === 429) rateLimited = true;
    if (status === 401 || status === 403) authError = true;
  };

  if (cdp && typeof cdp.on === "function") {
    cdp.on("Network.responseReceived", handler);
  }

  return {
    getSummary() {
      return { rateLimited, authError, count: events.length, events: [...events] };
    },
    detach() {
      if (cdp && typeof cdp.off === "function") {
        cdp.off("Network.responseReceived", handler);
      }
    }
  };
}
