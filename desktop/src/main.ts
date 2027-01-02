import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, type BrowserWindowConstructorOptions, dialog, Menu, type MenuItemConstructorOptions, type MessageBoxSyncOptions, nativeTheme, powerMonitor, type Rectangle, screen, session, shell, type WebContents } from "electron";
import { readConfig } from "../../backend/src/config.ts";
import { Backend, given } from "./backend.ts";
import { isOurs, mayAsk, opensOutside } from "./rules.ts";
import { shellEnv } from "./shellEnv.ts";

// The app for the Mac and for Windows (and Linux, built by hand): starts the backend and shows its page in a window. All else is the backend's and the page's.

const NAME = "Z7 Code";
const MAC = process.platform === "darwin";
const WINDOWS = process.platform === "win32";
const PLACE = "place.json";
/** No Node and nothing of Electron for a page. */
const PAGE = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: true } as const;
/** No bar of macOS: the page draws one in its own colours (`.window-bar` in index.css), with room for the three buttons. */
const FRAME: BrowserWindowConstructorOptions = MAC ? { titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 8 }, webPreferences: PAGE } : { autoHideMenuBar: true, webPreferences: PAGE };

app.enableSandbox();
// The window keeps no sign-ins, so macOS is not asked for its Keychain.
if (MAC) app.commandLine.appendSwitch("use-mock-keychain");
// So Windows shows notices under the app's name, and one button for it at the bottom. There only: elsewhere Electron has no such call.
else if (WINDOWS) app.setAppUserModelId("io.github.zohaib3249.z7code");

// Opened from the Finder or a Linux menu, the app lacks what the user's shell adds to PATH. Windows has no such shell to ask.
// Windows keeps all of it in the app's own environment: OS, USERPROFILE, APPDATA, PATH… Without them installers refuse
// ("supports Windows only") and programs miss their folders.
const env: NodeJS.ProcessEnv = WINDOWS ? { ...process.env, ...given(), Z7_HOME: join(app.getPath("appData"), NAME) } : { ...given(), ...(await shellEnv()) };
let dataDir: string;
try {
  dataDir = WINDOWS ? env.Z7_HOME! : readConfig(env).dataDir;
  // In the app's own folder: there no agent can write, or it could put its own words into the page.
  mkdirSync(join(dataDir, "window"), { recursive: true, mode: 0o700 });
  app.setPath("userData", join(dataDir, "window"));
  app.setPath("sessionData", join(dataDir, "window"));
} catch (err) {
  dialog.showErrorBox(`${NAME} can't open its folder`, err instanceof Error ? err.message : String(err));
  app.exit(1);
  throw err;
}

const backend = new Backend();
let port = 0;
let main: BrowserWindow | undefined;
let computerIsClosing = false;
let quitting = false;
/** All is ended: now the app may go. */
let over = false;
/** The window really closes, not only out of sight. */
let leaving = false;
/** The user goes back to what is not saved. */
let unsaved: (() => void) | undefined;

if (app.requestSingleInstanceLock()) {
  // Whatever the second one was started with is not listened to: an agent could be behind it.
  app.on("second-instance", show);
  app.on("activate", show);
  app.on("window-all-closed", () => {});
  app.on("web-contents-created", (_e, contents) => guard(contents));
  app.on("before-quit", (e) => {
    if (over) return;
    e.preventDefault();
    void quit();
  });
  // Not awaited here: Electron is only ready when this file is through.
  void app.whenReady().then(ready);
} else app.exit(0);

async function ready(): Promise<void> {
  powerMonitor.on("shutdown", () => {
    computerIsClosing = true;
    app.quit();
  });
  Menu.setApplicationMenu(menu());
  const allowed = (contents: WebContents | null, what: string, from: string, top: boolean) => contents !== null && top && mayAsk(what) && isOurs(from, port);
  session.defaultSession.setPermissionRequestHandler((contents, what, answer, from) => answer(allowed(contents, what, from.requestingUrl, from.isMainFrame)));
  session.defaultSession.setPermissionCheckHandler((contents, what, from, about) => allowed(contents, what, from, about.isMainFrame));
  session.defaultSession.setDevicePermissionHandler(() => false);
  backend.onGone = () => void again("Z7 Code stopped working", "Agents that were at work were stopped too. Start it again to go on; your chats are kept.");
  await start();
}

async function start(): Promise<void> {
  try {
    port = await backend.start(env, dataDir);
    if (MAC && !(await answers(port))) await untilAllowed();
    waiting?.destroy();
    waiting = undefined;
    // A page that is open connects again by itself, with what is written in it.
    if (!main) await (main = open()).loadURL(`http://127.0.0.1:${port}/`).catch(() => {});
    show();
  } catch (err) {
    if (quitting) return;
    await again(`${NAME} can't start`, err instanceof Error ? err.message : String(err));
  }
}

/** Shown while macOS asks whether the app may reach the user's folders. */
let waiting: BrowserWindow | undefined;

/** One quick look: does it say anything? */
const answers = (at: number) => fetch(`http://127.0.0.1:${at}/`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok, () => false);
/** macOS asks whether the app may open the user's folders, and what reads there stands still until the user answers. */
async function untilAllowed(): Promise<void> {
  const window = (waiting = new BrowserWindow({ width: 480, height: 220, title: NAME, resizable: false, maximizable: false, fullscreenable: false, webPreferences: PAGE }));
  window.on("close", () => !quitting && waiting === window && app.quit());
  void window.loadURL(words("Z7 Code is still starting. If macOS asks whether it may open files in a folder, click “Allow”. The question may be behind another window.")).catch(() => {});
  while (!quitting && !(await answers(port))) await new Promise((r) => setTimeout(r, 500));
}

const words = (text: string) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><title>${NAME}</title><style>:root{color-scheme:light dark}body{font:15px/1.5 "Segoe UI",system-ui,sans-serif;height:90vh;display:grid;place-content:center;text-align:center;margin:0 32px}</style><body>${text}`)}`;

async function again(message: string, detail: string): Promise<void> {
  if (quitting) return;
  const { response } = await ask({ type: "warning", message, detail, buttons: ["Start again", "Quit"], defaultId: 0, cancelId: 1 });
  if (response === 0) await start();
  else app.quit();
}

const ask = (what: MessageBoxSyncOptions) => (main?.isVisible() ? dialog.showMessageBox(main, what) : dialog.showMessageBox(what));

// ---------- the window ----------

function open(): BrowserWindow {
  const window = new BrowserWindow({ ...place(), ...FRAME, title: NAME, show: false, minWidth: 390, minHeight: 480, backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f0f1a" : "#f8f8fc" });
  window.on("session-end", () => (computerIsClosing = true));
  // What shows for a moment while the window is made larger.
  window.webContents.on("did-change-theme-color", (_e, colour) => colour && window.setBackgroundColor(colour));
  window.webContents.on("render-process-gone", (_e, { reason }) => {
    if (reason !== "clean-exit" && !quitting) setTimeout(() => !window.isDestroyed() && window.reload(), 1000);
  });
  // Agents go on without a window, as with other programs of the Mac. Quit ends them.
  window.on("close", (e) => {
    keepPlace(window.getNormalBounds());
    if (leaving) return;
    e.preventDefault();
    // Windows and Linux have no Dock where an app without a window could be found again, so closing it quits.
    if (!MAC) return app.quit();
    if (window.isFullScreen()) window.once("leave-full-screen", () => window.hide()).setFullScreen(false);
    else window.hide();
  });
  return window;
}

function show(): void {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

function place(): Partial<Rectangle> {
  const usual = { width: 1360, height: 880 };
  try {
    const at = JSON.parse(readFileSync(join(dataDir, "window", PLACE), "utf8")) as Rectangle;
    const { x, y, width, height } = screen.getDisplayMatching(at).workArea;
    // The screen it was on may be gone.
    const fits = at.x < x + width - 100 && at.x + at.width > x + 100 && at.y >= y - 10 && at.y < y + height - 100;
    return fits ? at : { width: Math.min(at.width, width), height: Math.min(at.height, height) };
  } catch {
    return usual;
  }
}
function keepPlace(at: Rectangle): void {
  try {
    writeFileSync(join(dataDir, "window", PLACE), JSON.stringify(at));
  } catch {
    // Then it opens where it usually does.
  }
}

// ---------- what a page may do ----------

function guard(contents: WebContents): void {
  const outside = (url: string) => {
    if (opensOutside(url)) void shell.openExternal(url);
  };
  const stay = (e: { preventDefault(): void }, url: string) => {
    if (isOurs(url, port)) return;
    e.preventDefault();
    outside(url);
  };
  contents.on("will-navigate", (e) => stay(e, e.url));
  contents.on("will-redirect", (e) => e.isMainFrame && stay(e, e.url));
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url, port)) return { action: "allow", overrideBrowserWindowOptions: { ...FRAME, width: 1000, height: 760 } };
    outside(url);
    return { action: "deny" };
  });
  contents.on("will-prevent-unload", (e) => {
    const what = { type: "warning", message: "Some changes are not saved", detail: "They are lost if you go on.", buttons: ["Go back", "Go on without saving"], defaultId: 0, cancelId: 0 } as const satisfies MessageBoxSyncOptions;
    show();
    // Here "prevent" means: go on all the same.
    if (dialog.showMessageBoxSync(what) === 1) e.preventDefault();
    else unsaved?.();
  });
  contents.on("context-menu", (_e, { isEditable, selectionText, linkURL, editFlags }) => {
    const items: MenuItemConstructorOptions[] = [
      ...(opensOutside(linkURL) ? [{ label: "Open in the browser", click: () => outside(linkURL) }] : []),
      ...(isEditable ? [{ role: "cut", enabled: editFlags.canCut } as const] : []),
      ...(isEditable || selectionText !== "" ? [{ role: "copy", enabled: editFlags.canCopy } as const] : []),
      ...(isEditable ? [{ role: "paste", enabled: editFlags.canPaste } as const, { role: "selectAll" } as const] : []),
    ];
    if (items.length > 0) Menu.buildFromTemplate(items).popup();
  });
}

function menu(): Menu {
  const page = () => (BrowserWindow.getFocusedWindow() ?? main)?.webContents;
  const zoom = (by: number | null) => page()?.setZoomLevel(by === null ? 0 : Math.max(-3, Math.min(4, page()!.getZoomLevel() + by)));
  // With keys the page and its terminal don't use.
  if (!MAC) return Menu.buildFromTemplate([{ label: "View", submenu: [{ label: "Reload the page", accelerator: "F5", click: () => page()?.reload() }, { type: "separator" }, { label: "Actual size", accelerator: "Ctrl+0", click: () => zoom(null) }, { label: "Larger", accelerator: "Ctrl+Plus", click: () => zoom(0.5) }, { label: "Smaller", accelerator: "Ctrl+-", click: () => zoom(-0.5) }, { type: "separator" }, { role: "togglefullscreen" }, { type: "separator" }, { label: `Quit ${NAME}`, click: () => app.quit() }] }]);
  return Menu.buildFromTemplate([
    { label: NAME, submenu: [{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Reload the page", accelerator: "Cmd+R", click: () => page()?.reload() },
        { type: "separator" },
        { label: "Actual size", accelerator: "Cmd+0", click: () => zoom(null) },
        { label: "Larger", accelerator: "Cmd+Plus", click: () => zoom(0.5) },
        { label: "Smaller", accelerator: "Cmd+-", click: () => zoom(-0.5) },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { label: "Window", role: "window", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }, { type: "separator" }, { label: NAME, accelerator: "Cmd+1", click: show }] },
  ]);
}

// ---------- the end ----------

async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  if (!computerIsClosing) {
    const n = await backend.atWork();
    if (n !== 0) {
      const message = n === null ? "Quit all the same?" : n === 1 ? "An agent is at work in one chat" : `Agents are at work in ${n} chats`;
      const detail = n === null ? "Z7 Code does not say if an agent is at work. One that is would be stopped." : "If you quit, they stop where they are. What they did so far is kept, and you can go on in the chat later.";
      const { response } = await ask({ type: "warning", message, detail, buttons: ["Quit", "Keep working"], defaultId: 1, cancelId: 1 });
      if (response === 1) return void (quitting = false);
    }
    if (main && !(await closes(main))) return void (quitting = leaving = false);
  }
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  // What the page kept last is not on the disk by itself yet.
  session.defaultSession.flushStorageData();
  await backend.stop();
  over = true;
  app.exit(0);
}

/** False = something is not saved and the user goes back to it. */
const closes = (window: BrowserWindow): Promise<boolean> =>
  new Promise((done) => {
    leaving = true;
    unsaved = () => done(false);
    window.once("closed", () => done(true));
    window.close();
  });
