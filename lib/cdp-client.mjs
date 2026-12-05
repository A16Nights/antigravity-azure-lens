// 纯原生 Node.js (>=22) CDP WebSocket 客户端（零外部依赖）

export class CdpClient {
  constructor(wsUrl, { connectTimeoutMs = 10000 } = {}) {
    this.wsUrl = wsUrl;
    this.connectTimeoutMs = connectTimeoutMs;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect() {
    if (typeof WebSocket !== "function") {
      throw new Error("当前 Node.js 运行时不支持原生 WebSocket（需要 Node >= 22）");
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { this.ws?.close(); } catch {}
          reject(new Error(`CDP WebSocket 连接超时 (${this.connectTimeoutMs}ms)`));
        }
      }, this.connectTimeoutMs);

      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(this);
      });

      ws.addEventListener("error", (ev) => {
        const msg = ev?.message || "CDP WebSocket 连接失败";
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(msg));
        }
      });

      ws.addEventListener("message", (ev) => {
        this._onMessage(ev.data);
      });

      ws.addEventListener("close", () => {
        this.closed = true;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error("CDP 连接已断开"));
        }
        this.pending.clear();
      });
    });
  }

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        p.resolve(msg.result || {});
      }
      return;
    }
    if (msg.method) {
      const set = this.listeners.get(msg.method);
      if (set) {
        for (const fn of [...set]) {
          try { fn(msg.params || {}); } catch {}
        }
      }
    }
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.off(method, fn);
  }

  off(method, fn) {
    this.listeners.get(method)?.delete(fn);
  }

  waitForEvent(method, timeoutMs = 15000, predicate = null) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`等待 CDP 事件 ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      const off = this.on(method, (params) => {
        if (predicate && !predicate(params)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (!this.ws || this.closed) {
      return Promise.reject(new Error("CDP 未连接或已关闭"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用 ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true, timeoutMs = 20000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise,
        returnByValue,
        userGesture: true
      },
      timeoutMs
    );
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "页面脚本执行异常";
      throw new Error(text);
    }
    return res.result?.value;
  }

  async navigate(url, timeoutMs = 25000) {
    await this.send("Page.enable");
    const loaded = this.waitForEvent("Page.loadEventFired", timeoutMs).catch(() => null);
    await this.send("Page.navigate", { url }, timeoutMs);
    await loaded;
  }

  async insertText(text) {
    await this.send("Input.insertText", { text: String(text) }, 20000);
  }

  async pressEnter() {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
  }

  close() {
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("CDP 连接已关闭"));
    }
    this.pending.clear();
    try { this.ws?.close(); } catch {}
    this.listeners.clear();
  }
}
