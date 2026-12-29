// Makes the installer for Windows: `node desktop/buildWindows.ts`, on Linux with an x64 processor and `makensis`. GitHub does it, see README.md here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packager } from "@electron/packager";
import { about, bundleMain, closeDoors, getNode, HERE, makeBackend, makePage, NAME, OUT, packing, run, say, stop, workFolder } from "./parts.ts";

const SETUP = join(OUT, "z7-code-windows.exe");

if (process.platform !== "linux" || process.arch !== "x64") stop("The app for Windows is built on Linux with an x64 processor: its backend runs in the Linux inside of Windows.");
const work = workFolder();
try {
  say("1/5  the page");
  const linux = join(work, "linux");
  mkdirSync(linux);
  makePage(join(linux, "z7"));

  say("2/5  the backend for the Linux inside of Windows");
  makeBackend(join(linux, "z7"));
  copyFileSync(await getNode("linux-x64", work), join(linux, "node"));
  for (const name of ["start.sh", "run.sh"]) copyFileSync(join(HERE, "linux", name), join(linux, name));
  writeFileSync(join(linux, "version"), about.version);
  // Unpacked by the window (src/wsl.ts), so Linux needs no program for it. The installer can't make it any smaller.
  const packed = join(work, "linux.tar.zst");
  const tar = join(work, "linux.tar");
  run("tar", ["--owner=0", "--group=0", "-cf", tar, "-C", linux, "."]);
  run("zstd", ["-q", "-T0", "-19", "--long=27", "--rm", tar, "-o", packed]);
  const hash = createHash("sha256");
  for await (const part of createReadStream(packed)) hash.update(part as Buffer);

  say("3/5  the window");
  const main = join(work, "main");
  await bundleMain(main);
  const [app] = await packager({
    ...packing(),
    dir: main,
    out: work,
    platform: "win32",
    arch: "x64",
    icon: join(HERE, "icon.ico"),
    win32metadata: { CompanyName: NAME, FileDescription: NAME, ProductName: NAME },
  });
  const resources = join(app!, "resources");
  renameSync(packed, join(resources, "linux.tar.zst"));
  writeFileSync(join(resources, "linux.json"), JSON.stringify({ id: `${about.version}-${hash.digest("hex").slice(0, 12)}` }));
  // The words of the browser in other languages. The app speaks English.
  for (const name of readdirSync(join(app!, "locales"))) if (name !== "en-US.pak") rmSync(join(app!, "locales", name));

  say("4/5  closing it");
  await closeDoors(join(app!, `${NAME}.exe`));

  say("5/5  the installer");
  rmSync(SETUP, { force: true });
  execFileSync("makensis", ["-V2", `-DVERSION=${about.version}`, `-DFROM=${app!}`, `-DTO=${SETUP}`, `-DICON=${join(HERE, "icon.ico")}`, join(HERE, "windows/installer.nsi")], { stdio: "inherit" });
  say(`\n${SETUP}  (${Math.round(statSync(SETUP).size / 1e6)} MB)`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
