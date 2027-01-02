// Makes the installer for Windows: `node desktop/buildWindows.ts`. The backend now runs natively in Windows, so the
// installer bundles a Windows Node beside the Electron window and the packed z7/ repo — the same layout as the Mac app.
// makensis wraps it into an installer; on Linux that is `apt install nsis`, on Windows it ships with the NSIS package.
// GitHub does it, see README.md here.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { packager } from "@electron/packager";
import { about, bundleMain, closeDoors, getNode, HERE, makeBackend, makePage, NAME, OUT, packing, ROOT, say, stop, type Target, workFolder } from "./parts.ts";

const SETUP = join(OUT, "z7-code-windows.exe");
const WINDOWS: Target = { os: "win32", cpu: "x64" };
/** The way in from the user's phone: `pnpm remote:build --windows`. Without it the app works, only not from the phone. */
const PROGRAMS = ["remote/bin/z7-remote.exe"];

// The Windows Node and the win32 shell come ready from the web, so any processor can build this.
const work = workFolder();
try {
  say("1/4  the backend and the page");
  const main = join(work, "main");
  await bundleMain(main);
  // Beside the window, not in it: packed into app.asar, the Node of the app could not read it, and the app would say a part of it is missing.
  const inside = join(work, "z7");
  makePage(inside);
  const programs = PROGRAMS.filter((p) => existsSync(join(ROOT, p)));
  for (const p of PROGRAMS) if (!programs.includes(p)) say(`Without ${p}: it is not built yet.`);
  makeBackend(inside, programs, WINDOWS);
  // Without these the app has no terminals, no Claude chats and no artifacts. pnpm installs them only with the
  // `supportedArchitectures` windows.yml sets; on a computer that is not Windows they are missing otherwise.
  const store = readdirSync(join(inside, "node_modules/.pnpm"));
  for (const name of ["@anthropic-ai+claude-agent-sdk-win32-x64@", "@rolldown+binding-win32-x64-msvc@"]) {
    if (!store.some((id) => id.startsWith(name))) stop(`${name.slice(0, -1).replace("+", "/")} for Windows is not installed. Install the packages for Windows too (see the step in .github/workflows/windows.yml), then build again.`);
  }
  const pty = store.find((id) => id.startsWith("node-pty@"));
  if (!pty || !existsSync(join(inside, "node_modules/.pnpm", pty, "node_modules/node-pty/prebuilds/win32-x64/pty.node"))) stop("The terminal program for Windows (node-pty) is missing. Run pnpm install again, then build again.");

  say("2/4  the window");
  const [app] = await packager({
    ...packing(),
    dir: main,
    out: work,
    platform: "win32",
    arch: "x64",
    icon: join(HERE, "icon.ico"),
    win32metadata: { CompanyName: NAME, FileDescription: NAME, ProductName: NAME },
  });
  // The repo and the Windows Node beside it, at the same spots the Mac app keeps its own (desktop/src/backend.ts).
  renameSync(inside, join(app!, "resources", "z7"));
  copyFileSync(await getNode("win-x64", work), join(app!, "resources", "node.exe"));
  for (const part of ["node.exe", "z7/backend/src/index.ts", "z7/frontend/dist/index.html"]) if (!existsSync(join(app!, "resources", part))) stop(`The app would miss ${part}. Build it again.`);
  // The words of the browser in other languages. The app speaks English.
  for (const name of readdirSync(join(app!, "locales"))) if (name !== "en-US.pak") rmSync(join(app!, "locales", name));

  say("3/4  closing it");
  await closeDoors(join(app!, `${NAME}.exe`));

  say("4/4  the installer");
  rmSync(SETUP, { force: true });
  execFileSync("makensis", ["-V2", `-DVERSION=${about.version}`, `-DFROM=${app!}`, `-DTO=${SETUP}`, `-DICON=${join(HERE, "icon.ico")}`, join(HERE, "windows/installer.nsi")], { stdio: "inherit" });
  say(`\n${SETUP}  (${Math.round(statSync(SETUP).size / 1e6)} MB)`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
