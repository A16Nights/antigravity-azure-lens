// 苍蓝星瞳 · 统一 DOM 选择器注册表与健康自检脚本（Wave 2 P1）
export const SELECTORS_VERSION = "2026.12.1";

export const SELECTORS = Object.freeze({
  editor: [
    'rich-textarea [contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'textarea[aria-label]'
  ],
  sendButton: [
    'button.send-button',
    'button[aria-label*="Send"]',
    'button[aria-label*="发送"]'
  ],
  modelResponse: [
    'model-response',
    'message-content',
    '.model-response-text'
  ],
  fileInput: [
    'input[type="file"]'
  ],
  captchaFrame: [
    'iframe[src*="recaptcha"]',
    'iframe[src*="challenge"]',
    '#captcha-form'
  ],
  signInCta: [
    'a[href*="accounts.google.com/ServiceLogin"]',
    'a[href*="accounts.google.com/v3/signin"]'
  ]
});

export function buildSelectorDoctorExpr() {
  return `(() => {
    const map = ${JSON.stringify(SELECTORS)};
    const report = {};
    for (const [key, list] of Object.entries(map)) {
      let matched = null;
      for (const sel of list) {
        if (document.querySelector(sel)) { matched = sel; break; }
      }
      report[key] = { ok: Boolean(matched), matchedSelector: matched };
    }
    return { version: ${JSON.stringify(SELECTORS_VERSION)}, url: location.href, report };
  })()`;
}
