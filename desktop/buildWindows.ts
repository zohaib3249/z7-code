// Makes the installer for Windows: `node desktop/buildWindows.ts`. The backend now runs natively in Windows, so the
// installer bundles a Windows Node beside the Electron window and the packed z7/ repo — the same layout as the Mac app.
// makensis wraps it into an installer; on Linux that is `apt install nsis`, on Windows it ships with the NSIS package.
// GitHub does it, see README.md here.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { packager } from "@electron/packager";
import { about, bundleMain, closeDoors, getNode, HERE, makeBackend, makePage, NAME, OUT, packing, run, say, stop, workFolder } from "./parts.ts";

const SETUP = join(OUT, "z7-code-windows.exe");

// The Windows Node and the win32 shell come ready from the web, so any processor can build this.
const work = workFolder();
try {
  say("1/4  the backend and the page");
  const main = join(work, "main");
  await bundleMain(main);
  const inside = join(main, "z7");
  makePage(inside);
  makeBackend(inside);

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
  // The Windows Node beside it, at the same spot the Mac app keeps its own.
  copyFileSync(await getNode("win-x64", work), join(app!, "resources", "node.exe"));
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
