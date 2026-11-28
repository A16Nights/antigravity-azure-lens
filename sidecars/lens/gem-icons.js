// 1:1 Google Material Symbols Rounded/Outlined 矢量图标库 + Gemini 四角星 Logo
window.GemIcons = (() => {
  let gradSeq = 0;

  const S = (body, cls = "") =>
    `<svg class="gm-ico ${cls}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

  const F = (d, cls = "") =>
    `<svg class="gm-ico ${cls}" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;

  // 100% Google 官方原版 Gemini 四色极光星芒 SVG（离线本地静态文件，零 ID 冲突）
  const sparkle = (size = 20) =>
    `<img class="gm-sparkle" src="/gemini-sparkle.svg" width="${size}" height="${size}" alt="" aria-hidden="true" draggable="false" />`;

  const fileBadge = (ext = "FILE", size = 18) => {
    const e = String(ext || "FILE").toUpperCase();
    if (/^(JPG|JPEG|PNG|GIF|WEBP|BMP|SVG)$/.test(e)) {
      return `<span class="gm-file-badge gm-fb-img" style="width:${size}px;height:${size}px" title="${e}">
        <svg viewBox="0 0 16 16" width="${Math.round(size * 0.72)}" height="${Math.round(size * 0.72)}" fill="#fff"><path d="M2 12.5h12l-3.6-4.8-2.7 3.5-1.9-2.3L2 12.5zM5.2 6.4a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z"/></svg>
      </span>`;
    }
    if (/^(MD|TXT|DOC|DOCX|PDF)$/.test(e)) {
      return `<span class="gm-file-badge gm-fb-doc" style="width:${size}px;height:${size}px" title="${e}">
        <svg viewBox="0 0 16 16" width="${Math.round(size * 0.7)}" height="${Math.round(size * 0.7)}" fill="#fff"><path d="M3 3.5h10v1.5H3zm0 3.7h10v1.5H3zm0 3.7h6.5v1.5H3z"/></svg>
      </span>`;
    }
    if (/^(XLS|XLSX|CSV)$/.test(e)) {
      return `<span class="gm-file-badge gm-fb-sheet" style="width:${size}px;height:${size}px" title="${e}">
        <svg viewBox="0 0 16 16" width="${Math.round(size * 0.7)}" height="${Math.round(size * 0.7)}" fill="#fff"><path d="M2 3h12v10H2V3zm1.5 2v2h3.5V5H3.5zm5 0v2h4V5h-4zm-5 3.5v3h3.5v-3H3.5zm5 0v3h4v-3h-4z"/></svg>
      </span>`;
    }
    return `<span class="gm-file-badge gm-fb-code" style="width:${size}px;height:${size}px" title="${e}">
      <svg viewBox="0 0 16 16" width="${Math.round(size * 0.72)}" height="${Math.round(size * 0.72)}" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"><polyline points="5.5 4.5 2.5 8 5.5 11.5"/><polyline points="10.5 4.5 13.5 8 10.5 11.5"/></svg>
    </span>`;
  };

  const icons = {
    sparkle: () => sparkle(20),
    sparkleSm: () => sparkle(18),
    menu: () => S('<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>'),
    dockLeft: () => S('<rect x="3" y="4" width="18" height="16" rx="2.5"/><line x1="9" y1="4" x2="9" y2="20"/>'),
    search: () => S('<circle cx="11" cy="11" r="6.5"/><line x1="20" y1="20" x2="15.8" y2="15.8"/>'),
    newChat: () => S('<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M18.5 3.5a2.1 2.1 0 0 1 3 3L12 16l-4 1 1-4 9.5-9.5z"/>'),
    library: () => S('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
    schedule: () => S('<circle cx="12" cy="12" r="8.5"/><polyline points="12 7.5 12 12 15.2 14"/>'),
    school: () => S('<path d="M2 9.5L12 4.5l10 5-10 5-10-5z"/><path d="M6 11.5v5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-5"/><line x1="22" y1="9.5" x2="22" y2="15"/>'),
    moreHoriz: () => F('M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'),
    moreVert: () => F('M12 8a1.75 1.75 0 1 0 0-3.5A1.75 1.75 0 0 0 12 8zm0 2.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5zm0 5.75a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5z'),
    add: () => S('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
    close: () => S('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>'),
    filter: () => S('<polygon points="3.5 5 20.5 5 14 12.6 14 19 10 17 10 12.6 3.5 5"/>'),
    settings: () => S('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    attach: () => S('<path d="M16.5 6.5v10a4.5 4.5 0 0 1-9 0V6a3 3 0 0 1 6 0v9.5a1.5 1.5 0 0 1-3 0V7"/>'),
    drive: () => S('<path d="M9 4.5h6l5.5 9.5-3 5.2H6.5l-3-5.2L9 4.5z"/><line x1="6.5" y1="14" x2="20.5" y2="14"/><line x1="12" y1="4.5" x2="6.5" y2="14"/>'),
    code: () => S('<polyline points="8 7 3 12 8 17"/><polyline points="16 7 21 12 16 17"/><line x1="13.5" y1="5" x2="10.5" y2="19"/>'),
    photo: () => S('<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M20.5 15.5l-4.5-4.5-6 6-2.5-2.5-4 4"/>'),
    notebook: () => S('<path d="M5 4.5h12.5a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z"/><line x1="8" y1="4.5" x2="8" y2="19.5"/><line x1="11.5" y1="9" x2="15.5" y2="9"/><line x1="11.5" y1="13" x2="15.5" y2="13"/>'),
    makeImage: () => S('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M7.5 14.5c1.5-2.5 3.5-3.5 5-1.5s3.5 1 4.5-2"/><circle cx="8.5" cy="9" r="1.2" fill="currentColor" stroke="none"/>'),
    makeVideo: () => S('<rect x="3" y="5" width="18" height="14" rx="3"/><line x1="3" y1="9.5" x2="21" y2="9.5"/><line x1="8" y1="5" x2="9.5" y2="9.5"/><line x1="14" y1="5" x2="15.5" y2="9.5"/>'),
    makeMusic: () => S('<path d="M9 17.5V6.5l10-2v11"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>'),
    canvas: () => S('<rect x="3.5" y="3.5" width="11" height="11" rx="2"/><rect x="9.5" y="9.5" width="11" height="11" rx="2"/><line x1="15" y1="12.5" x2="15" y2="17.5"/><line x1="12.5" y1="15" x2="17.5" y2="15"/>'),
    deepResearch: () => S('<ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(45 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-45 12 12)"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>'),
    learn: () => S('<path d="M2.5 6.5c2.5-1 5.5-1 8 1v11c-2.5-1.5-5.5-1.5-8-.5v-11.5z"/><path d="M21.5 6.5c-2.5-1-5.5-1-8 1v11c2.5-1.5 5.5-1.5 8-.5v-11.5z"/>'),
    personSpark: () => S('<circle cx="9.5" cy="8" r="3.2"/><path d="M3.5 19c0-3 2.7-5 6-5s6 2 6 5"/><path d="M19 6l.9 2.1L22 9l-2.1.9L19 12l-.9-2.1L16 9l2.1-.9L19 6z" fill="currentColor" stroke="none"/>'),
    screenShare: () => S('<rect x="3" y="4.5" width="18" height="12.5" rx="2.2"/><line x1="8" y1="20" x2="16" y2="20"/><path d="M12 13.5V9.5m0 0l-2.2 2.2M12 9.5l2.2 2.2"/>'),
    mic: () => S('<rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><line x1="12" y1="18" x2="12" y2="21"/>'),
    send: () => S('<line x1="12" y1="19" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/>'),
    stop: () => F('M6.5 6.5h11v11h-11z'),
    chevronDown: () => S('<polyline points="6 9 12 15 18 9"/>'),
    chevronRight: () => S('<polyline points="9 6 15 12 9 18"/>'),
    arrowDown: () => S('<line x1="12" y1="5" x2="12" y2="19"/><polyline points="6.5 13.5 12 19 17.5 13.5"/>'),
    thumbUp: () => S('<path d="M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3zm0 0l3.2-6.4A1.5 1.5 0 0 1 13 4.3V9h5.3a2 2 0 0 1 1.96 2.4l-1.3 6.5A2 2 0 0 1 17 20H7"/>'),
    thumbDown: () => S('<path d="M7 14V4H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h3zm0 0l3.2 6.4A1.5 1.5 0 0 0 13 19.7V15h5.3a2 2 0 0 0 1.96-2.4l-1.3-6.5A2 2 0 0 0 17 4H7"/>'),
    redo: () => S('<path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5"/><polyline points="20 4 20 8.5 15.5 8.5"/>'),
    copy: () => S('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
    edit: () => S('<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4L16.5 4.5z"/>'),
    branch: () => S('<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 8.2c0 3.5-4 4-12 4.3"/>'),
    volume: () => S('<polygon points="4 9.5 8.5 9.5 13.5 5 13.5 19 8.5 14.5 4 14.5 4 9.5"/><path d="M16.8 8.8a4.5 4.5 0 0 1 0 6.4"/><path d="M19.3 6.3a8 8 0 0 1 0 11.4"/>'),
    docs: () => S('<path d="M6 3.5h8l4.5 4.5V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/><polyline points="14 3.5 14 8 18.5 8"/><line x1="8.5" y1="12" x2="15.5" y2="12"/><line x1="8.5" y1="15.5" x2="13.5" y2="15.5"/>'),
    mail: () => S('<rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3.5 6.5 12 13 20.5 6.5"/>'),
    thoughts: () => S('<path d="M9.5 4a4.5 4.5 0 0 0-4.3 5.8A3.8 3.8 0 0 0 6 17h3.5V4zM14.5 4a4.5 4.5 0 0 1 4.3 5.8A3.8 3.8 0 0 1 18 17h-3.5V4z"/><line x1="12" y1="4" x2="12" y2="20"/>'),
    share: () => S('<circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><line x1="8.2" y1="10.8" x2="15.8" y2="6.7"/><line x1="8.2" y1="13.2" x2="15.8" y2="17.3"/>'),
    pin: () => S('<path d="M9 4h6l-1 5 3 3v1.5H7V12l3-3-1-5z"/><line x1="12" y1="13.5" x2="12" y2="20"/>'),
    trash: () => S('<polyline points="4 6.5 20 6.5"/><path d="M9.5 4h5"/><path d="M6.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-13"/>'),
    unread: () => S('<path d="M4 5.5h12v10H8l-4 3.5v-13.5z"/><circle cx="19" cy="6" r="2.5" fill="currentColor" stroke="none"/>'),
    tableSheet: () => S('<rect x="3.5" y="4" width="17" height="16" rx="2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><line x1="3.5" y1="14.5" x2="20.5" y2="14.5"/><line x1="9.5" y1="9.5" x2="9.5" y2="20"/>'),
    gem: () => S('<polygon points="12 3 20 9.5 12 21 4 9.5 12 3"/><line x1="4" y1="9.5" x2="20" y2="9.5"/><polyline points="9 3 7.5 9.5 12 21 16.5 9.5 15 3"/>'),
    usage: () => S('<path d="M12 3.5a8.5 8.5 0 1 1-7.8 5.2"/><path d="M12 3.5v8.5h8.5"/>'),
    openNew: () => S('<path d="M14 4h6v6"/><line x1="10" y1="14" x2="20" y2="4"/><path d="M19 14v5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 19.5v-12A1.5 1.5 0 0 1 5.5 6H10"/>'),
    download: () => S('<path d="M12 4v11"/><polyline points="7.5 10.5 12 15 16.5 10.5"/><path d="M4.5 19h15"/>'),
    dark: () => S('<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z"/>'),
    light: () => S('<circle cx="12" cy="12" r="4"/><line x1="12" y1="2.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21.5"/><line x1="4.5" y1="12" x2="2.5" y2="12"/><line x1="21.5" y1="12" x2="19.5" y2="12"/><line x1="5.6" y1="5.6" x2="7.3" y2="7.3"/><line x1="16.7" y1="16.7" x2="18.4" y2="18.4"/><line x1="18.4" y1="5.6" x2="16.7" y2="7.3"/><line x1="7.3" y1="16.7" x2="5.6" y2="18.4"/>'),
    check: () => S('<polyline points="5 12.5 10 17.5 19.5 7"/>'),
    lock: () => S('<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>'),
    windowApp: () => S('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><line x1="3" y1="8.5" x2="21" y2="8.5"/>'),
    // 官方虚线气泡 + 铅笔「临时对话」图标（图 5）
    tempChat: () => S('<path d="M19.5 12a7.5 7.5 0 1 1-7.5-7.5" stroke-dasharray="2.4 2.6"/><path d="M15.8 5.2l3 3L12.5 14.5l-3.4.6.6-3.4 6.1-6.5z"/>'),
    // 「更多 -> 自定义」六边形齿轮图标（图 6）
    customizeHex: () => S('<polygon points="12 3 19.8 7.5 19.8 16.5 12 21 4.2 16.5 4.2 7.5 12 3"/><circle cx="12" cy="12" r="2.8"/>'),
    // 官方设置菜单全套图标（图 7）
    subOne: () => S('<circle cx="12" cy="12" r="8.5"/><path d="M10.5 9.5L12.5 8v8"/>'),
    ultraSpark: () => F('M12 2.5c.6 5 4.5 8.9 9.5 9.5-5 .6-8.9 4.5-9.5 9.5-.6-5-4.5-8.9-9.5-9.5 5-.6 8.9-4.5 9.5-9.5z'),
    themeHalf: () => S('<circle cx="12" cy="12" r="4"/><path d="M12 8v8a4 4 0 0 1 0-8z" fill="currentColor" stroke="none"/><line x1="12" y1="2.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21.5"/><line x1="4.5" y1="12" x2="2.5" y2="12"/><line x1="21.5" y1="12" x2="19.5" y2="12"/><line x1="5.6" y1="5.6" x2="7.3" y2="7.3"/><line x1="16.7" y1="16.7" x2="18.4" y2="18.4"/><line x1="18.4" y1="5.6" x2="16.7" y2="7.3"/><line x1="7.3" y1="16.7" x2="5.6" y2="18.4"/>'),
    taskSpark: () => S('<path d="M14 4l1.2 3.2L18.5 8.5l-3.3 1.3L14 13l-1.2-3.2L9.5 8.5l3.3-1.3L14 4z"/><line x1="4" y1="15" x2="9" y2="15"/><line x1="4" y1="19" x2="11" y2="19"/>'),
    globe: () => S('<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.8" ry="8.5"/><line x1="3.8" y1="9.5" x2="20.2" y2="9.5"/><line x1="3.8" y1="14.5" x2="20.2" y2="14.5"/>'),
    watermark: () => S('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M7.5 14.5l3-3.5 2.5 2.5 3.5-4.5 2.5 3"/>'),
    uploadBox: () => S('<path d="M12 15V4"/><polyline points="7.5 8.5 12 4 16.5 8.5"/><path d="M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>'),
    linkChain: () => S('<path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.2"/><path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.42-1.42"/>'),
    feedback: () => S('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H8l-4 3.5V5.5z"/><line x1="12" y1="8" x2="12" y2="11.5"/><circle cx="12" cy="14" r=".7" fill="currentColor"/>'),
    helpCircle: () => S('<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 1c0 1.6-2.5 2-2.5 3.5"/><circle cx="12" cy="16.5" r=".7" fill="currentColor"/>'),
    pinLoc: () => S('<path d="M12 20.5s-6-5.3-6-10.2a6 6 0 1 1 12 0c0 4.9-6 10.2-6 10.2z"/><circle cx="12" cy="10.3" r="2.2"/>'),
    activityClock: () => S('<path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5"/><polyline points="4 4.5 4 8.5 8 8.5"/><polyline points="12 8 12 12.2 15 14"/>')
  };

  return {
    get(name) {
      return icons[name] ? icons[name]() : "";
    },
    fileBadge
  };
})();
