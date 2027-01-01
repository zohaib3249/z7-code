// Makes "Z7 Code.app" for this kind of Mac: `pnpm app:build`, with `--pack` also packed for other Macs. See README.md here.
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
const { values: asked } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "--"), options: { pack: { type: "boolean" }, data: { type: "string" }, port: { type: "string" } } });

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
  // Claude Code and Node keep the signatures of their makers.
  const by = signer();
  const sign = (path: string, ...more: string[]) => run("/usr/bin/codesign", ["--force", ...by, "--timestamp=none", ...more, path]);
  for (const program of programs) sign(join(resources, "z7", program));
  sign(app, "--deep");
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);

  say("5/5  done");
  rmSync(APP, { recursive: true, force: true });
  renameSync(app, APP);
  say(`\n${APP}  (${size(APP)})`);
  if (asked.pack) pack();
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}

/**
 * With the certificate `own-signature.sh` made on this Mac, macOS knows the next build as the same app and keeps what the
 * user allowed. Without one "-" = by nobody: no certificate is looked for.
 */
function signer(): string[] {
  const at = join(homedir(), ".z7-code-signing/mac");
  const keychain = join(at, "z7.keychain-db");
  if (!existsSync(keychain)) return ["--sign", "-"];
  const password = readFileSync(join(at, "password.txt"), "utf8").trim();
  // Opened first, else macOS asks the user for a password they can't know.
  const open = spawnSync("/usr/bin/security", ["-i"], { input: `unlock-keychain -p ${password} "${keychain}"\n`, encoding: "utf8" });
  if (open.status !== 0) stop(`The certificate in ${at} can't be opened. Delete that folder, run desktop/own-signature.sh, then build again.`);
  const { fingerprint } = new X509Certificate(readFileSync(join(at, "certificate.pem")));
  return ["--sign", fingerprint.replaceAll(":", ""), "--keychain", keychain];
}

/** 50 MB of words of the browser in other languages. The app speaks English. */
function onlyEnglish(app: string): void {
  for (const folder of ["Contents/Resources", "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources"]) {
    for (const name of readdirSync(join(app, folder))) if (/\.lproj$/.test(name) && !/^en(_US|-US)?\.lproj$/.test(name)) rmSync(join(app, folder, name), { recursive: true });
  }
}

/** A disk image the usual way: open, drag to Applications, done. `hdiutil`'s UDZO format compresses it. */
function pack(): void {
  const packed = join(OUT, "z7-code-mac.dmg");
  rmSync(packed, { force: true });
  // A staging folder with the app and a link to Applications, so the open DMG shows both.
  const stage = join(OUT, ".dmg-stage");
  rmSync(stage, { recursive: true, force: true });
  run("/bin/mkdir", ["-p", stage]);
  run("/bin/cp", ["-R", join(OUT, `${NAME}.app`), stage]);
  run("/bin/ln", ["-s", "/Applications", join(stage, "Applications")]);
  run("/usr/bin/hdiutil", ["create", "-volname", NAME, "-srcfolder", stage, "-ov", "-fs", "HFS+", "-format", "UDZO", "-imagekey", "zlib-level=9", packed]);
  rmSync(stage, { recursive: true, force: true });
  say(`${packed}  (${Math.round(statSync(packed).size / 1e6)} MB)`);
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
