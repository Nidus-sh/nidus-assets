// @ts-check
// Nidus for Mac, Windows and Linux: the Nidus web app (nidus.sh and each
// company's subdomain) in its own window. Every feature comes from the web app,
// so the desktop app needs no changes when the web app gains one. What a
// browser can't do comes through the preload: reading invoices with Apple
// Intelligence on a Mac (invoice-reader.js) and installing updates (updater.js).

const { app, BrowserWindow, Menu, Notification, nativeTheme, shell, session, dialog, clipboard, ipcMain, systemPreferences } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const urls = require("./urls");
const invoiceReader = require("./invoice-reader");
const updater = require("./updater");

const PRODUCT = "Nidus Assets";

// Development runs (`npm start`, unpackaged) keep their own profile, so a dev
// sign-in never mixes with the installed app's, and can use dev Convex through
// Developer → Server: the hosted preview (https://preview-nidus-assets…, dev
// Convex) or this checkout's web app (`pnpm --filter web dev`, dev Convex).
// `NIDUS_URL` overrides the choice. Packaged builds always use nidus.sh.
if (!app.isPackaged) {
  app.setPath("userData", path.join(app.getPath("appData"), `${PRODUCT} (Development)`));
}
// Development only: `NIDUS_DEBUG_PORT=9333 npm start` opens Chrome DevTools Protocol on localhost.
if (!app.isPackaged && process.env.NIDUS_DEBUG_PORT) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.NIDUS_DEBUG_PORT);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
/** @type {Record<string, { label: string, url: string | undefined, files?: string }>} */
const SERVERS = {
  production: { label: "Production (nidus.sh)", url: undefined },
  preview: { label: "Development: hosted preview (dev Convex)", url: "https://preview-nidus-assets.dev-4ba.workers.dev" },
  local: {
    label: "Development: this checkout on 127.0.0.1:43123 (dev Convex)",
    url: "http://127.0.0.1:43123",
    // Dev Convex signs file links for the preview Worker's host.
    files: "https://preview-nidus-assets.dev-4ba.workers.dev",
  },
};
/** The bundle id the Swift Mac app had, so its updater installs this app over it. */
const APP_ID = "sh.nidus.app.prod";
const isMac = process.platform === "darwin";

// One window per person: a second launch focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/** The window menu items act on: the focused one, or the last one used. */
function current() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) return focused;
  const open = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  return open[open.length - 1] ?? null;
}

const isWindows = process.platform === "win32";

/**
 * The page's light or dark (theme:set), which can differ from the system's when
 * the person picks one in Nidus. Remembered, so the next window doesn't flash.
 * Until a page reports it, the system's is used.
 * @type {"light" | "dark" | null}
 */
let pageTheme = null;
const dark = () => (pageTheme ?? (nativeTheme.shouldUseDarkColors ? "dark" : "light")) === "dark";

/** Shown before the page paints (the desktop sidebar color in app.css). */
function windowBackground() {
  return dark() ? "#09090b" : "#f4f4f5";
}

/**
 * Windows: the minimize, maximize and close buttons in the page's 32px title
 * strip (app.css, `data-desktop="windows"`). Painted in the strip's own color:
 * a transparent overlay left them invisible over the page, with no hover.
 */
function titleBarOverlay() {
  return { color: windowBackground(), symbolColor: dark() ? "#e5e5e5" : "#262626", height: 32 };
}

function applyTheme() {
  for (const w of BrowserWindow.getAllWindows()) {
    w.setBackgroundColor(windowBackground());
    if (isWindows) w.setTitleBarOverlay(titleBarOverlay());
  }
}

// MARK: Saved state (window size, last page)

const statePath = () => path.join(app.getPath("userData"), "desktop.json");

/** @returns {{ bounds?: Electron.Rectangle, maximized?: boolean, lastUrl?: string, theme?: string }} */
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

/** @param {Record<string, unknown>} patch */
function saveState(patch) {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ ...loadState(), ...patch }));
  } catch {
    // Not being able to remember the window is not worth an error.
  }
}

/** The server a development run uses: NIDUS_URL, else NIDUS_SERVER (`npm run dev:local`), else the one picked last. */
function chosenServer() {
  if (app.isPackaged) return "production";
  if (process.env.NIDUS_URL) return "custom";
  const wanted = process.env.NIDUS_SERVER ?? loadState().server ?? "production";
  return SERVERS[wanted] ? wanted : "production";
}
const serverKey = chosenServer();
const DEV_URL = app.isPackaged ? undefined : process.env.NIDUS_URL || SERVERS[serverKey]?.url;
const DEV_FILES = app.isPackaged ? undefined : process.env.NIDUS_FILES_ORIGIN || SERVERS[serverKey]?.files;

/** Switches a development run to another server and restarts it. @param {string} key */
function switchServer(key) {
  if (key === serverKey) return;
  saveState({ server: key, lastUrl: undefined });
  app.relaunch();
  app.exit(0);
}

// MARK: Offline page

/** @param {string} target */
function offlinePage(target) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${PRODUCT}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  main { text-align: center; max-width: 360px; padding: 24px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { opacity: .75; line-height: 1.5; margin: 0 0 20px; }
  a { display: inline-block; padding: 8px 18px; border-radius: 8px; background: #2563eb; color: white; text-decoration: none; }
</style></head><body><main>
  <h1>Can't reach Nidus</h1>
  <p>Check your internet connection, then try again.</p>
  <a href="${encodeURI(target)}">Try Again</a>
</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

// MARK: Window

/**
 * Opens a window. The first one comes back where it was; later ones (New
 * Window, a Nidus link opened in a new window) sit a little below and right of
 * the current one. On a Mac, `tab` adds it as a tab of the current window.
 * @param {{ url?: string, tab?: boolean }} [options]
 */
function createWindow(options = {}) {
  const state = loadState();
  const from = current();
  const offset = from ? from.getBounds() : null;
  const bounds = offset ? { ...offset, x: offset.x + 24, y: offset.y + 24 } : state.bounds;
  /** @type {Electron.BrowserWindowConstructorOptions} */
  const chrome = isMac
    ? {
        // The page draws its own title strip (app.css, `data-desktop`) in the
        // sidebar's color; the traffic lights sit in it.
        titleBarStyle: "hidden",
        trafficLightPosition: { x: 17, y: 20 },
        backgroundColor: windowBackground(),
        tabbingIdentifier: "nidus",
      }
    : isWindows
      ? { titleBarStyle: "hidden", titleBarOverlay: titleBarOverlay(), backgroundColor: windowBackground() }
      : { backgroundColor: windowBackground() };
  const win = new BrowserWindow({
    title: PRODUCT,
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 820,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 400,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    ...chrome,
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      additionalArguments: [`--nidus-version=${app.getVersion()}`],
    },
  });
  if (!from && state.maximized) win.maximize();
  if (options.tab && from && isMac) from.addTabbedWindow(win);
  win.once("ready-to-show", () => win.show());

  const contents = win.webContents;
  contents.setUserAgent(`${contents.getUserAgent()} NidusDesktop/${app.getVersion()}`);

  // Stay on Nidus and Microsoft sign-in; send everything else to the browser.
  // A sign-in in progress (Microsoft, or a company's own identity provider
  // behind it) may move between https pages freely; links clicked on Nidus
  // pages to other sites open in the browser.
  // Marketing pages never show: the public home becomes sign-in (signing out or
  // leaving the demo can land there); the guide, pricing and legal pages open in the browser.
  /** @param {string} target @returns {boolean} true when handled */
  const leaveMarketing = (target) => {
    const where = urls.marketingTarget(target, DEV_URL);
    if (!where) return false;
    if (where === "sign-in") contents.loadURL(new URL("/sign-in", target).toString());
    else shell.openExternal(target);
    return true;
  };
  contents.on("will-navigate", (event, target) => {
    if (urls.marketingTarget(target, DEV_URL)) {
      event.preventDefault();
      leaveMarketing(target);
      return;
    }
    if (urls.keepsNavigation(contents.getURL(), target, DEV_URL) || target.startsWith("data:text/html")) return;
    event.preventDefault();
    if (urls.opensExternally(target)) shell.openExternal(target);
  });
  contents.on("will-redirect", (event, target) => {
    if (urls.marketingTarget(target, DEV_URL)) {
      event.preventDefault();
      leaveMarketing(target);
      return;
    }
    if (urls.keepsRedirect(target, DEV_URL)) return;
    event.preventDefault();
    if (urls.opensExternally(target)) shell.openExternal(target);
  });
  contents.setWindowOpenHandler(({ url }) => {
    // A Nidus page meant for a new tab (⌘-click, "open in new tab") opens in a
    // new app window; files and other sites open in the browser.
    if (urls.isAppUrl(url, DEV_URL) && !new URL(url).pathname.startsWith("/files/")) {
      createWindow({ url });
    } else if (urls.opensExternally(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  contents.on("did-navigate", (_event, target) => {
    if (urls.worthRemembering(target, DEV_URL)) saveState({ lastUrl: target });
  });
  contents.on("did-navigate-in-page", (_event, target, isMainFrame) => {
    if (!isMainFrame) return;
    // A link inside the app (the sign-in page's logo, a guide link) moved to a marketing page.
    if (urls.marketingTarget(target, DEV_URL)) {
      const where = urls.marketingTarget(target, DEV_URL);
      leaveMarketing(target);
      if (where === "browser" && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      return;
    }
    if (urls.worthRemembering(target, DEV_URL)) saveState({ lastUrl: target });
  });
  contents.on("did-fail-load", (_event, code, _description, failedUrl, isMainFrame) => {
    // -3 is an aborted load (a redirect or a new navigation), not an outage.
    if (!isMainFrame || code === -3 || !urls.staysInWindow(failedUrl, DEV_URL)) return;
    contents.loadURL(offlinePage(failedUrl));
  });

  contents.on("context-menu", (_event, params) => {
    /** @type {Electron.MenuItemConstructorOptions[]} */
    const items = [];
    for (const word of params.dictionarySuggestions.slice(0, 5)) {
      items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    }
    if (params.misspelledWord) {
      items.push({ label: "Add to Dictionary", click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
      items.push({ type: "separator" });
    }
    if (params.linkURL && urls.isAppUrl(params.linkURL, DEV_URL) && !new URL(params.linkURL).pathname.startsWith("/files/")) {
      items.push({ label: "Open Link in New Window", click: () => createWindow({ url: params.linkURL }) });
      if (isMac) items.push({ label: "Open Link in New Tab", click: () => createWindow({ url: params.linkURL, tab: true }) });
      items.push({ label: "Copy Link", click: () => clipboard.writeText(params.linkURL) });
      items.push({ type: "separator" });
    } else if (params.linkURL && urls.opensExternally(params.linkURL)) {
      items.push({ label: "Open Link in Browser", click: () => shell.openExternal(params.linkURL) });
      items.push({ label: "Copy Link", click: () => clipboard.writeText(params.linkURL) });
      items.push({ type: "separator" });
    }
    if (params.isEditable) {
      items.push({ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
    } else if (params.selectionText) {
      items.push({ role: "copy" });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  const remember = () => {
    if (win.isDestroyed()) return;
    if (!win.isMaximized() && !win.isMinimized()) saveState({ bounds: win.getBounds() });
    saveState({ maximized: win.isMaximized() });
  };
  win.on("resize", remember);
  win.on("move", remember);
  win.on("close", remember);
  contents.loadURL(options.url && urls.isAppUrl(options.url, DEV_URL) ? options.url : urls.startUrl(state.lastUrl, DEV_URL));
  return win;
}

/** Loads a Nidus page in the window (menu items). @param {string} pathname */
function go(pathname) {
  const win = current() ?? createWindow();
  const here = win.webContents.getURL();
  let targetUrl;
  if (urls.isAppUrl(here, DEV_URL)) {
    const parsed = new URL(here);
    const first = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    const isPathHost =
      parsed.hostname === "assets.nidus.sh" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1";
    const appRoots = new Set(["admin", "approvals", "assets", "budgets", "bug-reports", "categories", "contracts", "dashboard", "discovery", "exports", "get-apps", "import", "inbox", "inventory", "invoices", "licenses", "lifecycle", "loaners", "locations", "mileage", "people", "profile", "projects", "receipts", "repairs", "reports", "scan", "support", "time", "vehicles", "sign-in", "platform"]);
    const prefix = isPathHost && first && !appRoots.has(first.toLowerCase()) ? `/${first}` : "";
    targetUrl = new URL(`${prefix}${pathname}`, parsed.origin).toString();
  } else {
    const base = new URL(urls.startUrl(undefined, DEV_URL)).origin;
    targetUrl = new URL(pathname, base).toString();
  }
  win.webContents.loadURL(targetUrl);
  win.show();
  win.focus();
}

/** A new window (or Mac tab) on the page the current one shows. @param {boolean} tab */
function newWindow(tab) {
  const here = current()?.webContents.getURL();
  createWindow({ url: here && urls.worthRemembering(here, DEV_URL) ? here : undefined, tab });
}

// MARK: Menu (the Mac's menu bar; on Windows and Linux hidden until Alt is pressed)

/** The standard About panel, with the app's icon and version (the Mac app's "About Nidus for IT"). */
function showAbout() {
  app.showAboutPanel();
}

/** Shows or hides the sidebar (the page's own toggle, ⌘B in the web app). */
function toggleSidebar() {
  current()?.webContents.executeJavaScript(`document.querySelector('[data-sidebar="trigger"]')?.click()`).catch(() => undefined);
}

/**
 * The Go menu, with the Swift Mac app's sections and shortcuts (⌘1–⌘9,
 * `MacSection.shortcut` in apps/ios/NidusMac/Shell/Navigation.swift).
 */
const GO = [
  ["Dashboard", "/dashboard"],
  ["Inbox", "/inbox"],
  ["Assets", "/assets"],
  ["Inventory", "/inventory"],
  ["People", "/people"],
  ["Locations", "/locations"],
  ["Reports", "/reports"],
  ["Projects", "/projects"],
  ["Scan", "/scan"],
];

/**
 * The menu bar. On a Mac it matches the Swift Mac app (`NidusCommands` in
 * apps/ios/NidusMac/Shell/MacShell.swift, on SwiftUI's standard menus):
 * Nidus for IT (About, Check for Updates…, Settings…), File (New Window,
 * New Tab, Close), Edit, View (sidebar, Reload, full screen), Go (sections
 * ⌘1–⌘9, Back), Window, and Help (Nidus User Guide, Report a Bug…). On
 * Windows and Linux the same menus sit under Alt.
 */
function buildMenu() {
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const developer = app.isPackaged
    ? []
    : [
        {
          label: "&Developer",
          submenu: [
            { label: "Server (restarts the app)", enabled: false },
            ...Object.entries(SERVERS).map(([key, server]) => ({
              label: server.label,
              type: /** @type {const} */ ("radio"),
              checked: key === serverKey,
              click: () => switchServer(key),
            })),
            ...(serverKey === "custom" ? [{ label: `NIDUS_URL: ${DEV_URL}`, type: /** @type {const} */ ("radio"), checked: true, enabled: false }] : []),
            { type: "separator" },
            { role: "toggleDevTools" },
          ],
        },
      ];
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac
      ? /** @type {Electron.MenuItemConstructorOptions[]} */ ([
          {
            label: PRODUCT,
            submenu: [
              { label: `About ${PRODUCT}`, click: showAbout },
              { label: "Check for Updates…", click: () => go("/get-apps") },
              { type: "separator" },
              { label: "Settings…", accelerator: "Cmd+,", click: () => go("/profile") },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide", label: `Hide ${PRODUCT}` },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit", label: `Quit ${PRODUCT}` },
            ],
          },
        ])
      : []),
    {
      label: "&File",
      submenu: [
        { label: "New Window", accelerator: "CmdOrCtrl+N", click: () => newWindow(false) },
        ...(isMac ? /** @type {Electron.MenuItemConstructorOptions[]} */ ([{ label: "New Tab", accelerator: "Cmd+T", click: () => newWindow(true) }]) : []),
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu", label: "&Edit" },
    {
      label: "&View",
      submenu: [
        { label: "Toggle Sidebar", accelerator: isMac ? "Ctrl+Cmd+S" : "Ctrl+Shift+S", click: toggleSidebar },
        { type: "separator" },
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => current()?.webContents.reload() },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "&Go",
      submenu: [
        ...GO.map(([label, path], index) => ({ label, accelerator: `CmdOrCtrl+${index + 1}`, click: () => go(path) })),
        { type: "separator" },
        { label: "Back", accelerator: isMac ? "Cmd+[" : "Alt+Left", click: () => current()?.webContents.navigationHistory.goBack() },
        { label: "Forward", accelerator: isMac ? "Cmd+]" : "Alt+Right", click: () => current()?.webContents.navigationHistory.goForward() },
      ],
    },
    ...(isMac ? /** @type {Electron.MenuItemConstructorOptions[]} */ ([{ role: "windowMenu" }]) : []),
    ...developer,
    {
      role: "help",
      label: "&Help",
      submenu: [
        { label: "Nidus User Guide", click: () => shell.openExternal("https://nidus.sh/doc") },
        { label: "Report a Bug…", click: () => go("/bug-reports") },
        ...(isMac
          ? []
          : /** @type {Electron.MenuItemConstructorOptions[]} */ ([
              { type: "separator" },
              { label: "Check for Updates…", click: () => go("/get-apps") },
              { label: `About ${PRODUCT}`, click: showAbout },
            ])),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// MARK: Permissions and downloads

function configureSession() {
  const ses = session.defaultSession;
  // Camera (label scanning), notifications, clipboard and full screen for Nidus pages only.
  const allowed = new Set(["media", "notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen"]);
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const ok = allowed.has(permission) && urls.isAppUrl(contents.getURL(), DEV_URL);
    // macOS asks the person once for the camera (an iPhone with Continuity Camera included).
    const wantsVideo = permission === "media" && "mediaTypes" in details && (details.mediaTypes ?? []).includes("video");
    if (ok && isMac && wantsVideo) {
      systemPreferences.askForMediaAccess("camera").then(callback, () => callback(false));
      return;
    }
    callback(ok);
  });
  ses.setPermissionCheckHandler((_contents, permission, origin) => allowed.has(permission) && urls.isAppUrl(origin, DEV_URL));
  // Exports, invoices and signed receipts: ask where to save, starting in Downloads.
  ses.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), item.getFilename()) });
  });
}

// MARK: Requests from the page (preload.js)

/** Only Nidus pages may call the desktop app. @param {Electron.IpcMainInvokeEvent} event */
function fromNidus(event) {
  return urls.isAppUrl(event.senderFrame?.url ?? "", DEV_URL);
}

/** Signed Nidus file links (invoice files, installers), and nothing else. @param {string} url */
function isNidusFile(url) {
  if (urls.isAppUrl(url, DEV_URL) && new URL(url).pathname.startsWith("/files/")) return true;
  // Development only: dev Convex signs file links for another host (its ITAM_FILES_ORIGIN).
  return !!DEV_FILES && url.startsWith(`${DEV_FILES.replace(/\/+$/, "")}/files/`);
}

/** Allowed update sources: Nidus GitHub Releases or signed Nidus file links. @param {string} url */
function isUpdateUrl(url) {
  return urls.isGitHubReleaseUrl(url) || isNidusFile(url);
}

let updating = false;

function registerIpc() {
  ipcMain.handle("invoice:status", (event) => (fromNidus(event) ? invoiceReader.status() : { available: false }));
  ipcMain.handle("invoice:read", (event, input) => {
    if (!fromNidus(event)) return { ok: false, message: "Not allowed." };
    return invoiceReader.read(input, isNidusFile, (line) => event.sender.send("invoice:progress", line));
  });
  // The page's own light or dark (its appearance setting may differ from the system's).
  ipcMain.on("theme:set", (event, mode) => {
    if (!fromNidus(event) || (mode !== "light" && mode !== "dark")) return;
    if (mode === pageTheme) return;
    pageTheme = mode;
    saveState({ theme: mode });
    applyTheme();
  });
  // Dock (Mac) and launcher (Linux) badge for unread alerts.
  ipcMain.on("badge:set", (event, count) => {
    if (!fromNidus(event)) return;
    const n = Math.max(0, Math.min(9999, Math.floor(Number(count) || 0)));
    app.setBadgeCount(n);
  });
  // A native notification; clicking it opens the page in the window that asked.
  ipcMain.on("notify", (event, notice) => {
    if (!fromNidus(event) || !Notification.isSupported() || !notice || typeof notice.title !== "string") return;
    const target = typeof notice.path === "string" && notice.path.startsWith("/") ? notice.path : "/inbox";
    const note = new Notification({ title: notice.title.slice(0, 200), body: String(notice.body ?? "").slice(0, 500) });
    note.on("click", () => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? current();
      if (!win) return void go(target);
      win.focus();
      win.webContents.loadURL(new URL(target, new URL(win.webContents.getURL()).origin).toString());
    });
    note.show();
  });
  ipcMain.handle("updates:install", async (event, release) => {
    if (!fromNidus(event)) return { ok: false, message: "Not allowed." };
    if (updating) return { ok: false, message: "An update is already downloading." };
    updating = true;
    try {
      return await updater.install(release, isUpdateUrl, (fraction) => event.sender.send("updates:progress", fraction));
    } finally {
      updating = false;
    }
  });
}

app.on("second-instance", () => {
  const win = current();
  if (!win) return void createWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.setName(PRODUCT);
app.setAboutPanelOptions({
  applicationName: PRODUCT,
  applicationVersion: app.getVersion(),
  copyright: "Copyright © Nidus",
  website: "https://nidus.sh",
  iconPath: path.join(__dirname, "..", "build", "icon.png"),
});

app.whenReady().then(() => {
  // Start in the theme the page used last time, so the window doesn't flash.
  const saved = loadState().theme;
  if (saved === "light" || saved === "dark") pageTheme = saved;
  if (process.platform === "win32") app.setAppUserModelId(APP_ID);
  configureSession();
  registerIpc();
  buildMenu();
  createWindow();
});

// A Mac app stays open with no window until it is quit; the Dock icon brings one back.
app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// With no page preference yet, the chrome follows the system's light or dark.
nativeTheme.on("updated", applyTheme);

// Never let a page attach a webview or another preload.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});
