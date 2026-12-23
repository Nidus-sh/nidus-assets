/**
 * Lightweight, zero-dependency inline UI widgets for ChatGPT Apps SDK and
 * standard MCP Apps hosts (`ui://nidus/*.html`).
 *
 * - Served as `text/html;profile=mcp-app` via `resources/read`.
 * - Linked from tool descriptors via both `_meta.ui.resourceUri` (open MCP Apps)
 *   and `_meta["openai/outputTemplate"]` (ChatGPT Apps SDK).
 * - Zero external network, script, font, or image origins (empty CSP allowlists).
 * - Hydrates from both `window.openai.toolOutput` / `openai:set_globals` and
 *   standard MCP Apps JSON-RPC `ui/notifications/tool-result` messages.
 * - Renders strictly via DOM APIs (`textContent`) so untrusted record fields
 *   can never inject HTML or scripts.
 */

/**
 * Off by default: ChatGPT formats tool responses cleanly in native text, and
 * disabling widgets avoids redundant cards + iframe timeouts. Flip to `true` to
 * re-enable the inline `ui://nidus/*.html` cards without rebuilding them.
 */
export const MCP_WIDGETS_ENABLED = false;

export const MCP_WIDGET_MIME_TYPE = "text/html;profile=mcp-app" as const;

export const ASSET_CARD_URI = "ui://nidus/asset-card.html" as const;
export const ASSET_LIST_URI = "ui://nidus/asset-list.html" as const;
export const PROJECT_CARD_URI = "ui://nidus/project-card.html" as const;

export type McpUiResourceDef = {
  uri: string;
  name: string;
  description: string;
  mimeType: typeof MCP_WIDGET_MIME_TYPE;
  _meta: {
    ui: {
      csp: { connectDomains: string[]; resourceDomains: string[] };
      prefersBorder: boolean;
    };
    "openai/widgetCSP": { connect_domains: string[]; resource_domains: string[] };
    "openai/widgetPrefersBorder": boolean;
  };
};

const EMPTY_WIDGET_META: McpUiResourceDef["_meta"] = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [] },
    prefersBorder: true,
  },
  "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
  "openai/widgetPrefersBorder": true,
};

export const MCP_UI_RESOURCES: readonly McpUiResourceDef[] = [
  {
    uri: ASSET_CARD_URI,
    name: "Nidus asset detail card",
    description: "Inline summary card for a single IT asset returned by get_asset.",
    mimeType: MCP_WIDGET_MIME_TYPE,
    _meta: EMPTY_WIDGET_META,
  },
  {
    uri: ASSET_LIST_URI,
    name: "Nidus asset search results",
    description: "Compact table of IT assets returned by search_assets.",
    mimeType: MCP_WIDGET_MIME_TYPE,
    _meta: EMPTY_WIDGET_META,
  },
  {
    uri: PROJECT_CARD_URI,
    name: "Nidus project brief card",
    description: "Inline summary card for an IT project, its tasks, and linked assets returned by get_project.",
    mimeType: MCP_WIDGET_MIME_TYPE,
    _meta: EMPTY_WIDGET_META,
  },
];

const TOOL_WIDGET_MAP: Record<string, { uri: string; invoking: string; invoked: string }> = {
  get_asset: {
    uri: ASSET_CARD_URI,
    invoking: "Loading asset from Nidus…",
    invoked: "Loaded asset from Nidus",
  },
  search_assets: {
    uri: ASSET_LIST_URI,
    invoking: "Searching Nidus assets…",
    invoked: "Found matching Nidus assets",
  },
  get_project: {
    uri: PROJECT_CARD_URI,
    invoking: "Loading project from Nidus…",
    invoked: "Loaded project from Nidus",
  },
};

export function mcpWidgetResources(enabled = MCP_WIDGETS_ENABLED): readonly McpUiResourceDef[] {
  return enabled ? MCP_UI_RESOURCES : [];
}

export function mcpWidgetToolMeta(toolName: string, enabled = MCP_WIDGETS_ENABLED): Record<string, unknown> | undefined {
  if (!enabled) return undefined;
  const entry = TOOL_WIDGET_MAP[toolName];
  if (!entry) return undefined;
  return {
    ui: { resourceUri: entry.uri },
    "openai/outputTemplate": entry.uri,
    "openai/widgetAccessible": false,
    "openai/toolInvocation/invoking": entry.invoking,
    "openai/toolInvocation/invoked": entry.invoked,
  };
}

const SHARED_CSS = `
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --surface: #f8f9fb;
  --border: #e5e7eb;
  --text: #111827;
  --muted: #6b7280;
  --accent: #d97706;
  --accent-bg: #fef3c7;
  --accent-text: #92400e;
  --good-bg: #dcfce7;
  --good-text: #166534;
  --warn-bg: #fef3c7;
  --warn-text: #92400e;
  --bad-bg: #fee2e2;
  --bad-text: #991b1b;
  --info-bg: #dbeafe;
  --info-text: #1e40af;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #141518;
    --surface: #1d1f24;
    --border: #2c2f36;
    --text: #f3f4f6;
    --muted: #9ca3af;
    --accent: #f59e0b;
    --accent-bg: #3b2a0a;
    --accent-text: #fcd34d;
    --good-bg: #0f2e1d;
    --good-text: #86efac;
    --warn-bg: #3b2a0a;
    --warn-text: #fcd34d;
    --bad-bg: #3b1416;
    --bad-text: #fca5a5;
    --info-bg: #172554;
    --info-text: #93c5fd;
  }
}
:root[data-theme="dark"] {
  --bg: #141518;
  --surface: #1d1f24;
  --border: #2c2f36;
  --text: #f3f4f6;
  --muted: #9ca3af;
  --accent: #f59e0b;
  --accent-bg: #3b2a0a;
  --accent-text: #fcd34d;
  --good-bg: #0f2e1d;
  --good-text: #86efac;
  --warn-bg: #3b2a0a;
  --warn-text: #fcd34d;
  --bad-bg: #3b1416;
  --bad-text: #fca5a5;
  --info-bg: #172554;
  --info-text: #93c5fd;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 14px;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 1.45;
}
.card { display: flex; flex-direction: column; gap: 12px; }
.header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.title-wrap { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.title { font-size: 15px; font-weight: 600; margin: 0; }
.sub { color: var(--muted); font-size: 12px; margin: 0; }
.pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.pill {
  display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
  font-size: 11px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap;
  background: var(--surface); color: var(--text); border: 1px solid var(--border);
}
.pill.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--accent-bg); color: var(--accent-text); border-color: transparent; }
.pill.good { background: var(--good-bg); color: var(--good-text); border-color: transparent; }
.pill.warn { background: var(--warn-bg); color: var(--warn-text); border-color: transparent; }
.pill.bad { background: var(--bad-bg); color: var(--bad-text); border-color: transparent; }
.pill.info { background: var(--info-bg); color: var(--info-text); border-color: transparent; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
  gap: 8px;
}
.kv {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 10px;
  display: flex; flex-direction: column; gap: 2px;
}
.k { font-size: 11px; color: var(--muted); }
.v { font-size: 12.5px; font-weight: 500; word-break: break-word; }
.v.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--border); padding-top: 10px; }
.section-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 0; }
.list { display: flex; flex-direction: column; gap: 6px; }
.row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 7px 10px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border);
}
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid var(--border); }
th { background: var(--surface); color: var(--muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
tr:last-child td { border-bottom: none; }
.bar-bg { height: 7px; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); overflow: hidden; }
.bar-fg { height: 100%; background: var(--accent); border-radius: 999px; }
.empty { color: var(--muted); padding: 16px 4px; text-align: center; }
.muted { color: var(--muted); }
.brand { font-size: 11px; color: var(--muted); display: flex; align-items: center; justify-content: space-between; }
`;

const SHARED_BOOTSTRAP = `
function el(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function statusTone(status) {
  var s = String(status || "").toLowerCase();
  if (s === "in_stock" || s === "active" || s === "done" || s === "good" || s === "new") return "good";
  if (s === "assigned" || s === "planned") return "info";
  if (s === "in_repair" || s === "on_hold" || s === "pending" || s === "fair") return "warn";
  if (s === "lost" || s === "retired" || s === "cancelled" || s === "poor") return "bad";
  return "";
}
function labelize(s) {
  return String(s || "").replace(/_/g, " ").replace(/\\b\\w/g, function(c) { return c.toUpperCase(); });
}
function applyTheme(theme) {
  if (theme === "dark" || theme === "light") document.documentElement.setAttribute("data-theme", theme);
}
function notifySize() {
  var h = Math.max(120, Math.ceil(document.documentElement.scrollHeight));
  var w = Math.ceil(document.documentElement.scrollWidth);
  try { if (window.openai && typeof window.openai.notifyIntrinsicHeight === "function") window.openai.notifyIntrinsicHeight(h); } catch (e) {}
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: w, height: h } }, "*");
    }
  } catch (e) {}
}
function extractPayload(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.structuredContent && typeof raw.structuredContent === "object") return raw.structuredContent;
  if (Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === "string") {
    try { return JSON.parse(raw.content[0].text); } catch (e) {}
  }
  return raw;
}
function bootWidget(renderFn) {
  var root = document.getElementById("root");
  var initId = 1;
  var initializedSent = false;
  function paint(data) {
    if (!data) return;
    root.textContent = "";
    renderFn(root, data);
    notifySize();
  }
  function checkOpenAi() {
    if (!window.openai) return;
    if (window.openai.theme) applyTheme(window.openai.theme);
    var out = window.openai.toolOutput || window.openai.structuredContent;
    if (out) paint(extractPayload(out));
  }
  window.addEventListener("openai:set_globals", checkOpenAi);
  window.addEventListener("message", function(ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.id === initId && msg.result && !initializedSent) {
      initializedSent = true;
      var hc = msg.result.hostContext;
      if (hc && hc.theme) applyTheme(hc.theme);
      try {
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
      } catch (e) {}
      notifySize();
      return;
    }
    if (msg.method === "ui/resource-teardown" && msg.id !== undefined) {
      try {
        window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      } catch (e) {}
      return;
    }
    if (msg.method === "ui/notifications/host-context-changed" && msg.params) {
      var theme = msg.params.theme || (msg.params.hostContext && msg.params.hostContext.theme);
      if (theme) applyTheme(theme);
      return;
    }
    if (msg.method === "ui/notifications/tool-result" && msg.params) {
      var data = extractPayload(msg.params);
      if (data) paint(data);
    }
  });
  checkOpenAi();
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({
        jsonrpc: "2.0",
        id: initId,
        method: "ui/initialize",
        params: { appInfo: { name: "nidus-widget", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" }
      }, "*");
    }
  } catch (e) {}
}
`;

function wrapHtml(title: string, renderScript: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>${SHARED_CSS}</style>
</head>
<body>
<div id="root" class="card"><p class="empty">Waiting for Nidus data…</p></div>
<script>
(function(){
${SHARED_BOOTSTRAP}
${renderScript}
})();
</script>
</body>
</html>`;
}

const ASSET_CARD_HTML = wrapHtml(
  "Nidus Asset",
  `
function addKv(grid, label, value, mono) {
  if (!value) return;
  var box = el("div", "kv");
  box.appendChild(el("span", "k", label));
  box.appendChild(el("span", mono ? "v mono" : "v", value));
  grid.appendChild(box);
}
bootWidget(function(root, a) {
  var hdr = el("div", "header");
  var tw = el("div", "title-wrap");
  tw.appendChild(el("h1", "title", a.name || a.assetTag || "Asset"));
  var subParts = [a.make, a.model, a.category].filter(Boolean);
  if (subParts.length) tw.appendChild(el("p", "sub", subParts.join(" · ")));
  hdr.appendChild(tw);

  var pills = el("div", "pills");
  if (a.assetTag) pills.appendChild(el("span", "pill mono", a.assetTag));
  if (a.status) pills.appendChild(el("span", "pill " + statusTone(a.status), labelize(a.status)));
  if (a.condition) pills.appendChild(el("span", "pill", "Condition: " + labelize(a.condition)));
  hdr.appendChild(pills);
  root.appendChild(hdr);

  var grid = el("div", "grid");
  addKv(grid, "Assigned to", a.holder && a.holder.name ? a.holder.name : "Unassigned");
  addKv(grid, "Location", a.location ? (a.location.path || a.location.name) : "—");
  if (Array.isArray(a.serials) && a.serials.length) addKv(grid, "Serial", a.serials.join(", "), true);
  if (a.warrantyExpires) addKv(grid, "Warranty expires", a.warrantyExpires);
  if (a.purchaseCost || a.purchaseDate) {
    addKv(grid, "Purchase", [a.purchaseCost, a.purchaseDate].filter(Boolean).join(" · "));
  }
  if (a.vendor) addKv(grid, "Vendor", a.vendor);
  if (a.costCenter) addKv(grid, "Cost center", a.costCenter);
  root.appendChild(grid);

  if (Array.isArray(a.projects) && a.projects.length) {
    var ps = el("div", "section");
    ps.appendChild(el("h2", "section-title", "Linked projects"));
    var pp = el("div", "pills");
    a.projects.forEach(function(p) {
      var label = p.code ? p.code + " · " + p.name : p.name;
      pp.appendChild(el("span", "pill", label));
    });
    ps.appendChild(pp);
    root.appendChild(ps);
  }

  if (Array.isArray(a.repairs) && a.repairs.length) {
    var rs = el("div", "section");
    rs.appendChild(el("h2", "section-title", "Recent repairs & maintenance"));
    var rl = el("div", "list");
    a.repairs.slice(0, 5).forEach(function(r) {
      var row = el("div", "row");
      var left = el("div", "title-wrap");
      left.appendChild(el("span", "v", r.title || labelize(r.kind)));
      if (r.openedAt) left.appendChild(el("span", "k", "Opened " + r.openedAt));
      row.appendChild(left);
      row.appendChild(el("span", "pill " + statusTone(r.status), labelize(r.status)));
      rl.appendChild(row);
    });
    rs.appendChild(rl);
    root.appendChild(rs);
  }

  if (a.notes) {
    var ns = el("div", "section");
    ns.appendChild(el("h2", "section-title", "Notes"));
    ns.appendChild(el("p", "sub", a.notes));
    root.appendChild(ns);
  }

  var footer = el("div", "brand");
  footer.appendChild(el("span", "", "Nidus IT Asset Management"));
  root.appendChild(footer);
});
`,
);

const ASSET_LIST_HTML = wrapHtml(
  "Nidus Assets",
  `
bootWidget(function(root, data) {
  var items = Array.isArray(data.assets) ? data.assets : [];
  var total = typeof data.totalMatches === "number" ? data.totalMatches : items.length;

  var hdr = el("div", "header");
  var tw = el("div", "title-wrap");
  tw.appendChild(el("h1", "title", "IT Assets"));
  tw.appendChild(el("p", "sub", total === items.length ? total + " matching asset" + (total === 1 ? "" : "s") : "Showing " + items.length + " of " + total + " matches"));
  hdr.appendChild(tw);
  hdr.appendChild(el("span", "pill mono", "Nidus"));
  root.appendChild(hdr);

  if (items.length === 0) {
    root.appendChild(el("p", "empty", "No assets matched that search."));
    return;
  }

  var wrap = el("div", "table-wrap");
  var tbl = el("table");
  var thead = el("thead");
  var hr = el("tr");
  ["Tag", "Asset", "Status", "Holder", "Location", "Warranty"].forEach(function(col) {
    hr.appendChild(el("th", "", col));
  });
  thead.appendChild(hr);
  tbl.appendChild(thead);

  var tbody = el("tbody");
  items.forEach(function(item) {
    var tr = el("tr");
    var tdTag = el("td");
    tdTag.appendChild(el("span", "pill mono", item.assetTag || "—"));
    tr.appendChild(tdTag);

    var tdName = el("td");
    tdName.appendChild(el("div", "v", item.name || "—"));
    var meta = [item.make, item.model, item.category].filter(Boolean).join(" · ");
    if (meta) tdName.appendChild(el("div", "k", meta));
    tr.appendChild(tdName);

    var tdStatus = el("td");
    tdStatus.appendChild(el("span", "pill " + statusTone(item.status), labelize(item.status)));
    tr.appendChild(tdStatus);

    tr.appendChild(el("td", item.holder ? "" : "muted", item.holder || "Unassigned"));
    tr.appendChild(el("td", item.location ? "" : "muted", item.location || "—"));
    tr.appendChild(el("td", item.warrantyExpires ? "" : "muted", item.warrantyExpires || "—"));
    tbody.appendChild(tr);
  });
  tbl.appendChild(tbody);
  wrap.appendChild(tbl);
  root.appendChild(wrap);
});
`,
);

const PROJECT_CARD_HTML = wrapHtml(
  "Nidus Project",
  `
function addKv(grid, label, value) {
  if (!value) return;
  var box = el("div", "kv");
  box.appendChild(el("span", "k", label));
  box.appendChild(el("span", "v", value));
  grid.appendChild(box);
}
bootWidget(function(root, p) {
  var hdr = el("div", "header");
  var tw = el("div", "title-wrap");
  tw.appendChild(el("h1", "title", p.name || "Project"));
  if (p.description) tw.appendChild(el("p", "sub", p.description));
  hdr.appendChild(tw);

  var pills = el("div", "pills");
  if (p.code) pills.appendChild(el("span", "pill mono", p.code));
  if (p.status) pills.appendChild(el("span", "pill " + statusTone(p.status), labelize(p.status)));
  hdr.appendChild(pills);
  root.appendChild(hdr);

  var grid = el("div", "grid");
  addKv(grid, "Owner", p.owner || "—");
  if (p.budget) addKv(grid, "Budget", p.budget);
  if (p.startDay || p.dueDay) addKv(grid, "Schedule", [p.startDay, p.dueDay].filter(Boolean).join(" → "));
  if (p.costCenter) addKv(grid, "Cost center", p.costCenter);
  if (Array.isArray(p.locations) && p.locations.length) {
    addKv(grid, "Locations", p.locations.map(function(l) { return l.name; }).join(", "));
  }
  root.appendChild(grid);

  var tasks = Array.isArray(p.tasks) ? p.tasks : [];
  if (tasks.length) {
    var doneCount = tasks.filter(function(t) { return t.done; }).length;
    var pct = Math.round((doneCount / tasks.length) * 100);
    var ts = el("div", "section");
    ts.appendChild(el("h2", "section-title", "Checklist (" + doneCount + " of " + tasks.length + " done)"));
    var bg = el("div", "bar-bg");
    var fg = el("div", "bar-fg");
    fg.style.width = pct + "%";
    bg.appendChild(fg);
    ts.appendChild(bg);

    var tl = el("div", "list");
    tasks.slice(0, 12).forEach(function(t) {
      var row = el("div", "row");
      var left = el("span", t.done ? "muted" : "v", (t.done ? "✓ " : "○ ") + t.title);
      row.appendChild(left);
      if (t.dueDay) row.appendChild(el("span", "k", "Due " + t.dueDay));
      tl.appendChild(row);
    });
    ts.appendChild(tl);
    root.appendChild(ts);
  }

  var assets = Array.isArray(p.assets) ? p.assets : [];
  if (assets.length) {
    var as = el("div", "section");
    as.appendChild(el("h2", "section-title", "Linked assets (" + assets.length + ")"));
    var al = el("div", "list");
    assets.slice(0, 10).forEach(function(a) {
      var row = el("div", "row");
      var left = el("div", "pills");
      left.appendChild(el("span", "pill mono", a.assetTag));
      left.appendChild(el("span", "v", a.name));
      row.appendChild(left);
      var right = el("div", "pills");
      if (a.role) right.appendChild(el("span", "pill", labelize(a.role)));
      if (a.status) right.appendChild(el("span", "pill " + statusTone(a.status), labelize(a.status)));
      row.appendChild(right);
      al.appendChild(row);
    });
    as.appendChild(al);
    root.appendChild(as);
  }

  var footer = el("div", "brand");
  footer.appendChild(el("span", "", "Nidus IT Asset Management"));
  root.appendChild(footer);
});
`,
);

const WIDGET_HTML_BY_URI: Record<string, string> = {
  [ASSET_CARD_URI]: ASSET_CARD_HTML,
  [ASSET_LIST_URI]: ASSET_LIST_HTML,
  [PROJECT_CARD_URI]: PROJECT_CARD_HTML,
};

export function mcpWidgetResourceContent(uri: string, enabled = MCP_WIDGETS_ENABLED) {
  if (!enabled) return null;
  const html = WIDGET_HTML_BY_URI[uri];
  if (!html) return null;
  return {
    uri,
    mimeType: MCP_WIDGET_MIME_TYPE,
    text: html,
    _meta: EMPTY_WIDGET_META,
  };
}
