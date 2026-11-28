// 1:1 Gemini 原生排版、LaTeX 数学公式、表格块操作栏与内联引用芯片渲染器
window.GemMarkdown = (() => {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const GREEK = {
    alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", zeta: "ζ",
    eta: "η", theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ",
    nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ",
    phi: "φ", chi: "χ", psi: "ψ", omega: "ω",
    Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Omega: "Ω",
    times: "×", div: "÷", pm: "±", mp: "∓", cdot: "·", leq: "≤", geq: "≥", neq: "≠",
    approx: "≈", infty: "∞", rightarrow: "→", leftarrow: "←", Leftrightarrow: "⇔",
    sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇", in: "∈", subset: "⊂"
  };

  function formatLatex(raw) {
    let s = esc(raw.trim());
    s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '<span class="gm-frac"><span class="gm-frac-top">$1</span><span class="gm-frac-bot">$2</span></span>');
    s = s.replace(/\\sqrt\{([^{}]+)\}/g, '<span class="gm-sqrt">√<span class="gm-sqrt-body">$1</span></span>');
    s = s.replace(/\\([a-zA-Z]+)/g, (_m, k) => GREEK[k] || k);
    s = s.replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>").replace(/\^([a-zA-Z0-9])/g, "<sup>$1</sup>");
    s = s.replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>").replace(/_([a-zA-Z0-9])/g, "<sub>$1</sub>");
    s = s.replace(/\\,|\\;|\\quad/g, " ");
    return s;
  }

  function renderInline(raw) {
    const tokens = [];
    const stash = (html) => {
      const k = `@@GMTOK_${tokens.length}@@`;
      tokens.push(html);
      return k;
    };

    let src = String(raw ?? "");

    // 1. 内联引用胶囊 [[REF:filename::EXT]] -> 图 2 同款胶囊 + 悬停圆角预览卡片
    src = src.replace(/\[\[REF:([^\]|]+?)(?:::|\\?\|)([^\]]+)\]\]/g, (_m, fname, ext) => {
      const cleanName = fname.trim();
      const cleanExt = ext.trim().toUpperCase();
      const shortName = cleanName.length > 18 ? cleanName.slice(0, 14) + "…" : cleanName;
      const badge = window.GemIcons ? window.GemIcons.fileBadge(cleanExt, 16) : "";
      return stash(
        `<span class="gm-inline-ref-wrap">` +
          `<button type="button" class="gm-inline-ref-chip" data-preview-ref="${esc(cleanName)}" data-preview-ext="${esc(cleanExt)}">${esc(shortName)}</button>` +
          `<span class="gm-ref-hover-card" role="tooltip">` +
            `<span class="gm-ref-hover-top">${badge}<span class="gm-ref-hover-ext">${esc(cleanExt)}</span></span>` +
            `<span class="gm-ref-hover-name">${esc(cleanName)}</span>` +
          `</span>` +
        `</span>`
      );
    });

    // 2. 行内代码
    src = src.replace(/`([^`]+)`/g, (_m, code) => stash(`<code class="gm-inline-code">${esc(code)}</code>`));

    // 3. 行内 LaTeX ($...$ 或 \(...\))
    src = src.replace(/\\\((.+?)\\\)/g, (_m, f) => stash(`<span class="gm-math-inline">${formatLatex(f)}</span>`));
    src = src.replace(/(^|[^\\$])\$([^$\n]+?)\$/g, (_m, pfx, f) => pfx + stash(`<span class="gm-math-inline">${formatLatex(f)}</span>`));

    let s = esc(src);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a class="gm-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    return s.replace(/@@GMTOK_(\d+)@@/g, (_m, i) => tokens[Number(i)] || "");
  }

  function render(md, { tableCounterRef = { count: 0 } } = {}) {
    const src = String(md || "").replace(/\r\n/g, "\n");
    if (!src.trim()) return "";

    const blocks = [];
    const stashBlock = (html) => {
      const idx = blocks.length;
      blocks.push(html);
      return `\n@@GMBLOCK_${idx}@@\n`;
    };

    let safeSrc = src.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
      const cleanCode = code.replace(/\n$/, "");
      const copyIco = window.GemIcons ? window.GemIcons.get("copy") : "";
      return stashBlock(`
        <div class="gm-code-block">
          <div class="gm-code-head">
            <span class="gm-code-lang">${esc(lang || "code")}</span>
            <button type="button" class="gm-code-copy md-copy-code" data-code="${esc(cleanCode)}" title="复制代码">${copyIco}<span>复制代码</span></button>
          </div>
          <pre><code>${esc(cleanCode)}</code></pre>
        </div>
      `);
    });

    // 块级 LaTeX ($$...$$ 或 \[...\])
    safeSrc = safeSrc.replace(/\$\$([\s\S]+?)\$\$/g, (_m, f) => stashBlock(`<div class="gm-math-block">${formatLatex(f)}</div>`));
    safeSrc = safeSrc.replace(/\\\[([\s\S]+?)\\\]/g, (_m, f) => stashBlock(`<div class="gm-math-block">${formatLatex(f)}</div>`));

    const lines = safeSrc.split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      const bMatch = trimmed.match(/^@@GMBLOCK_(\d+)@@$/);
      if (bMatch) {
        out.push(blocks[Number(bMatch[1])] || "");
        i++;
        continue;
      }

      if (/^---+$/.test(trimmed)) {
        out.push('<hr class="gm-hr"/>');
        i++;
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl} class="gm-h gm-h${lvl}">${renderInline(hMatch[2])}</h${lvl}>`);
        i++;
        continue;
      }

      // 原生表格块：带横向滚动条 + 底部/右上角原生「导出到 Google 表格」「复制」操作
      if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
        const headerCells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim()));
          i++;
        }
        const tIdx = tableCounterRef.count++;
        const tsv = [headerCells.join("\t"), ...rows.map((r) => r.join("\t"))].join("\n");
        const sheetIco = window.GemIcons ? window.GemIcons.get("tableSheet") : "";
        const copyIco = window.GemIcons ? window.GemIcons.get("copy") : "";
        out.push(`
          <div class="gm-table-block">
            <div class="gm-table-scroll">
              <table class="gm-table">
                <thead><tr>${headerCells.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead>
                <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>
              </table>
            </div>
            <div class="gm-table-footer">
              <button type="button" class="gm-table-act" data-table-export="${tIdx}" title="导出到 Google 表格">${sheetIco}<span>导出到 Google 表格</span></button>
              <button type="button" class="gm-table-act" data-copy-table="${esc(tsv)}" title="复制表格">${copyIco}<span>复制</span></button>
            </div>
          </div>
        `);
        continue;
      }

      if (trimmed.startsWith("> ")) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith("> ")) {
          qLines.push(renderInline(lines[i].trim().slice(2)));
          i++;
        }
        out.push(`<blockquote class="gm-quote">${qLines.join("<br/>")}</blockquote>`);
        continue;
      }

      // 支持多级缩进的有序 / 无序列表（还原图 2 的 1. 标题 + ○ 空心圆嵌套项）
      if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        const listLines = [];
        while (i < lines.length && (/^\s*([-*+]|\d+\.)\s+/.test(lines[i]))) {
          listLines.push(lines[i]);
          i++;
        }
        out.push(renderNestedList(listLines));
        continue;
      }

      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s+|---+$|> |[-*+]\s+|\d+\.\s+|\||@@GMBLOCK_)/.test(lines[i].trim())
      ) {
        pLines.push(renderInline(lines[i]));
        i++;
      }
      out.push(`<p class="gm-p">${pLines.join("<br/>")}</p>`);
    }

    return out.join("");
  }

  function renderNestedList(lines) {
    let html = "";
    const stack = [];
    for (const raw of lines) {
      const m = raw.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
      if (!m) continue;
      const indent = Math.floor(m[1].length / 2);
      const tag = /^\d+\./.test(m[2]) ? "ol" : "ul";
      const content = m[3];
      while (stack.length > indent + 1) {
        const top = stack.pop();
        html += `</${top}>`;
      }
      if (stack.length === indent + 1 && stack[stack.length - 1] !== tag) {
        const top = stack.pop();
        html += `</${top}>`;
      }
      while (stack.length < indent + 1) {
        const cls = stack.length === 0 ? "gm-list" : "gm-list gm-list-sub";
        html += `<${tag} class="${cls}">`;
        stack.push(tag);
      }
      html += `<li>${renderInline(content)}</li>`;
    }
    while (stack.length) {
      html += `</${stack.pop()}>`;
    }
    return html;
  }

  return { render, renderInline };
})();
