// Makes "Z7 Code.app" for this kind of Mac: `pnpm app:build`, with `--dmg` also a disk image. See README.md here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { dbFile } from "../backend/src/lib/oldName.ts";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "..");
const OUT = join(HERE, "dist");
/** Downloads, kept for the next time. */
const KEPT = join(HERE, "node_modules/.cache/z7");
const about = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")) as { productName: string; version: string; devDependencies: Record<string, string> };
const NAME = about.productName;
const APP = join(OUT, `${NAME}.app`);

/** The Node the backend is made and tested with. Electron has another one, see README.md. */
const NODE = { version: "26.0.0", sha256: "880cf6f35eb9dea84b2373adba13b6023b50cc0decbad47b57824d146373265a" };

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

const say = (text: string) => console.log(text);
const run = (cmd: string, args: string[], cwd = ROOT) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
const isTest = (path: string) => /(\.test\.tsx?|\/src(\/.*)?\/test)$/.test(path);

if (process.platform !== "darwin" || process.arch !== "arm64") stop("The app can only be built on a Mac with Apple silicon.");
if (asked.data !== undefined && !existsSync(dbFile(asked.data))) stop(`There are no chats in ${asked.data}. Give the folder that has z7.db in it.`);
if (isOpen()) stop(`${NAME} is open. Quit it, then build again.`);
mkdirSync(KEPT, { recursive: true });
mkdirSync(OUT, { recursive: true });
// What a build left that was broken off.
for (const name of readdirSync(OUT)) if (name.startsWith(".making-")) rmSync(join(OUT, name), { recursive: true, force: true });
const programs = PROGRAMS.filter((p) => existsSync(join(ROOT, p)));
for (const p of PROGRAMS) if (!programs.includes(p)) say(`Without ${p}: it is not built yet.`);
const work = mkdtempSync(join(OUT, ".making-"));
try {
  say("1/5  the page");
  const inside = join(work, "z7");
  mkdirSync(inside);
  // Not into frontend/dist: `pnpm start` may be showing that one.
  run(process.execPath, [join(ROOT, "frontend/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", "--outDir", join(inside, "frontend/dist")], join(ROOT, "frontend"));

  say("2/5  the backend and its packages");
  for (const part of ["package.json", "backend/package.json", "backend/src", "shared", "frontend/package.json", "frontend/src", "docs/licences", ...programs]) {
    mkdirSync(dirname(join(inside, part)), { recursive: true });
    copy(join(ROOT, part), join(inside, part), (path) => !isTest(path));
  }
  copyPackages(inside);
  for (const program of programs) chmodSync(join(inside, program), 0o755);
  const node = await getNode();

  say("3/5  the window");
  const main = join(work, "main");
  await bundleMain(main);
  const [made] = await packager({
    dir: main,
    out: work,
    name: NAME,
    platform: "darwin",
    arch: "arm64",
    electronVersion: about.devDependencies.electron!,
    // Held against the list in the npm package, which the lockfile pins.
    download: { cacheRoot: join(KEPT, "electron"), checksums: JSON.parse(readFileSync(join(HERE, "node_modules/electron/checksums.json"), "utf8")) as Record<string, string> },
    asar: true,
    prune: false,
    quiet: true,
    icon: join(HERE, "icon.icns"),
    appBundleId: "io.github.zohaib3249.z7code",
    appVersion: about.version,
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
  await flipFuses(join(app, "Contents/MacOS", NAME), {
    version: FuseVersion.V1,
    // The app can't be started as a plain Node, be given code by its environment, or be opened with a debugger.
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    // Would need the Keychain.
    [FuseV1Options.EnableCookieEncryption]: false,
  });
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

/**
 * Only what the backend needs to run, from what is installed here, so the app has exactly the versions of the lockfile.
 * It keeps pnpm's own layout: every package is there once, and links lead to it.
 */
function copyPackages(inside: string): void {
  const store = join(ROOT, "node_modules/.pnpm");
  const from = (part: string, names?: string[]) => names ?? Object.keys((JSON.parse(readFileSync(join(ROOT, part, "package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies);
  // Of the page only what artifacts are made with when they are shown (backend/src/artifacts/component.ts).
  const wanted: [string, string[]][] = [["backend", from("backend")], ["frontend", ["react", "react-dom", "@fontsource-variable/geist"]]];
  const seen = new Set<string>();
  const follow = (link: string): void => {
    const id = relative(store, realpathSync(link)).split("/")[0]!;
    if (seen.has(id)) return;
    seen.add(id);
    const beside = join(store, id, "node_modules");
    for (const name of namesIn(beside)) {
      const path = join(beside, name);
      // A link that leads nowhere is a package for another kind of computer.
      if (lstatSync(path).isSymbolicLink() && existsSync(path)) follow(path);
    }
    mkdirSync(join(inside, "node_modules/.pnpm", id), { recursive: true });
    copy(beside, join(inside, "node_modules/.pnpm", id, "node_modules"), (path) => !isNotNeeded(path));
  };
  for (const [part, names] of wanted) {
    for (const name of names) {
      const link = join(ROOT, part, "node_modules", name);
      follow(link);
      const to = join(inside, part, "node_modules", name);
      mkdirSync(dirname(to), { recursive: true });
      copy(link, to);
    }
  }
}

/** Links stay links. The file itself is shared on the disk until one of the two changes; `cpSync` would copy it whole. */
function copy(from: string, to: string, take: (path: string) => boolean = () => true): void {
  if (!take(from)) return;
  const what = lstatSync(from);
  if (what.isSymbolicLink()) return symlinkSync(readlinkSync(from), to);
  if (!what.isDirectory()) return copyFileSync(from, to, constants.COPYFILE_FICLONE);
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) copy(join(from, name), join(to, name), take);
}

function namesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((n) => (n === ".bin" ? [] : n.startsWith("@") ? readdirSync(join(folder, n)).map((m) => join(n, m)) : [n]));
}

/** Large, and only for writing code with a package, for finding mistakes in it, or for other computers. */
function isNotNeeded(path: string): boolean {
  if (/\.(map|d\.[cm]?ts|tsbuildinfo)$/.test(path) || path.endsWith("/node_modules/.bin")) return true;
  if (/\/node-pty\/(src|deps|third_party|scripts|node_modules|prebuilds\/(?!darwin-arm64)[^/]+)$/.test(path)) return true;
  // Links to packages that are not here would break the signature.
  return lstatSync(path).isSymbolicLink() && !existsSync(path);
}

async function getNode(): Promise<string> {
  const name = `node-v${NODE.version}-darwin-arm64`;
  const program = join(KEPT, name);
  if (existsSync(program)) return program;
  say(`     getting Node ${NODE.version} from nodejs.org`);
  const r = await fetch(`https://nodejs.org/dist/v${NODE.version}/${name}.tar.xz`);
  if (!r.ok) stop("Node could not be downloaded from nodejs.org. Look at your internet connection and try again.");
  const packed = Buffer.from(await r.arrayBuffer());
  if (createHash("sha256").update(packed).digest("hex") !== NODE.sha256) stop("The Node that was downloaded is not the one expected. Try again; if it stays so, don't build.");
  const file = join(work, "node.tar.xz");
  writeFileSync(file, packed);
  run("/usr/bin/tar", ["-xJf", file, "-C", work, `${name}/bin/node`]);
  renameSync(join(work, name, "bin/node"), program);
  return program;
}

async function bundleMain(to: string): Promise<void> {
  mkdirSync(to);
  // The backend has it already.
  const { rolldown } = createRequire(join(ROOT, "backend/package.json"))("rolldown") as typeof import("../backend/node_modules/rolldown/dist/index.mjs");
  await using bundle = await rolldown({ input: join(HERE, "src/main.ts"), platform: "node", external: ["electron"], logLevel: "warn" });
  await bundle.write({ file: join(to, "main.js"), format: "esm" });
  writeFileSync(join(to, "package.json"), JSON.stringify({ name: "z7-code", productName: NAME, version: about.version, type: "module", main: "main.js" }));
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

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}
