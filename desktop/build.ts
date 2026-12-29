// Makes "Z7 Code.app" for this kind of Mac: `pnpm app:build`, with `--dmg` also a disk image. See README.md here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { packager } from "@electron/packager";
import { dbFile } from "../backend/src/lib/oldName.ts";
import { about, bundleMain, closeDoors, copy, getNode, HERE, makeBackend, makePage, NAME, OUT, packing, ROOT, run, say, stop, workFolder } from "./parts.ts";

const APP = join(OUT, `${NAME}.app`);

/**
 * Programs of our own that go along, from the root of the repo. In the app they lie at the same place beside the backend, and are
 * signed like the rest. One that is not built yet is left out.
 */
const PROGRAMS = ["remote/bin/z7-remote"];

/** What macOS shows when it asks the user. */
const REASONS = {
  NSDesktopFolderUsageDescription: "Agents, the terminal and the editor work in the folders you open. This one is on your Desktop.",
  NSDocumentsFolderUsageDescription: "Agents, the terminal and the editor work in the folders you open. This one is in your Documents.",
  NSDownloadsFolderUsageDescription: "You picked a file or folder in your Downloads.",
  NSRemovableVolumesUsageDescription: "You opened a folder on an external disk.",
  NSNetworkVolumesUsageDescription: "You opened a folder on a disk in your network.",
  NSLocalNetworkUsageDescription: "To reach servers in your own network, like a database, or one your page or a command in the terminal uses.",
};
/** Electron brings these along. Nothing in the app uses them. */
const NOT_USED = ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSAudioCaptureUsageDescription"];

/** `--data` = the folder with the chats, `--port`: both only when not the usual ones. */
const { values: asked } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "--"), options: { dmg: { type: "boolean" }, data: { type: "string" }, port: { type: "string" } } });

if (process.platform !== "darwin" || process.arch !== "arm64") stop("The app can only be built on a Mac with Apple silicon.");
if (asked.data !== undefined && !existsSync(dbFile(asked.data))) stop(`There are no chats in ${asked.data}. Give the folder that has z7.db in it.`);
if (isOpen()) stop(`${NAME} is open. Quit it, then build again.`);
const programs = PROGRAMS.filter((p) => existsSync(join(ROOT, p)));
for (const p of PROGRAMS) if (!programs.includes(p)) say(`Without ${p}: it is not built yet.`);
const work = workFolder();
try {
  say("1/5  the page");
  const inside = join(work, "z7");
  makePage(inside);

  say("2/5  the backend and its packages");
  makeBackend(inside, programs);
  const node = await getNode("darwin-arm64", work);

  say("3/5  the window");
  const main = join(work, "main");
  await bundleMain(main);
  const [made] = await packager({
    ...packing(),
    dir: main,
    out: work,
    platform: "darwin",
    arch: "arm64",
    icon: join(HERE, "icon.icns"),
    appBundleId: "io.github.zohaib3249.z7code",
    appCategoryType: "public.app-category.developer-tools",
    darwinDarkModeSupport: true,
    extendInfo: REASONS,
  });
  const app = join(made!, `${NAME}.app`);
  const resources = join(app, "Contents/Resources");
  renameSync(inside, join(resources, "z7"));
  copy(node, join(resources, "node"));
  if (asked.data !== undefined || asked.port !== undefined) writeFileSync(join(resources, "given.json"), JSON.stringify({ Z7_HOME: asked.data && realpathSync(asked.data), Z7_PORT: asked.port }));
  const plist = join(app, "Contents/Info.plist");
  for (const key of NOT_USED) quietly("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, plist]);
  onlyEnglish(app);

  say("4/5  closing and signing it");
  await closeDoors(join(app, "Contents/MacOS", NAME));
  // "-" = by nobody: no certificate is looked for. Claude Code and Node keep the signatures of their makers.
  const sign = (path: string, ...more: string[]) => run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", ...more, path]);
  for (const program of programs) sign(join(resources, "z7", program));
  sign(app, "--deep");
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);

  say("5/5  done");
  rmSync(APP, { recursive: true, force: true });
  renameSync(app, APP);
  say(`\n${APP}  (${size(APP)})`);
  if (asked.dmg) makeDmg();
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}

/** 50 MB of words of the browser in other languages. The app speaks English. */
function onlyEnglish(app: string): void {
  for (const folder of ["Contents/Resources", "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources"]) {
    for (const name of readdirSync(join(app, folder))) if (/\.lproj$/.test(name) && !/^en(_US|-US)?\.lproj$/.test(name)) rmSync(join(app, folder, name), { recursive: true });
  }
}

function makeDmg(): void {
  const dmg = join(OUT, `${NAME} ${about.version}.dmg`);
  const box = join(work, "dmg");
  mkdirSync(box);
  symlinkSync("/Applications", join(box, "Applications"));
  copy(APP, join(box, `${NAME}.app`));
  rmSync(dmg, { force: true });
  run("/usr/bin/hdiutil", ["create", "-quiet", "-volname", NAME, "-srcfolder", box, "-format", "ULFO", dmg]);
  say(`${dmg}  (${Math.round(statSync(dmg).size / 1e6)} MB)`);
}

function size(path: string): string {
  const kb = Number(execFileSync("/usr/bin/du", ["-sk", path], { encoding: "utf8" }).split("\t")[0]);
  return `${Math.round((kb * 1024) / 1e6)} MB`;
}

function isOpen(): boolean {
  return execFileSync("/bin/ps", ["-axo", "comm="], { encoding: "utf8" }).split("\n").some((line) => line.startsWith(join(APP, "Contents/")));
}

function quietly(cmd: string, args: string[]): void {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
  } catch {
    // It was not there.
  }
}
