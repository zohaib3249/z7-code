// What the apps for the Mac and for Windows are both made of. See build.ts and buildWindows.ts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";

export const HERE = import.meta.dirname;
export const ROOT = join(HERE, "..");
export const OUT = join(HERE, "dist");
/** Downloads, kept for the next time. */
export const KEPT = join(HERE, "node_modules/.cache/z7");
export const about = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")) as { productName: string; version: string; devDependencies: Record<string, string> };
export const NAME = about.productName;

/** The Node the backend is made and tested with. Electron has another one, see README.md. */
const NODE = { version: "26.0.0", sha256: { "darwin-arm64": "880cf6f35eb9dea84b2373adba13b6023b50cc0decbad47b57824d146373265a", "linux-x64": "345d558514c62622b5c7d1f7b5f2a19c31ab1405d217df49f010c5ea8decc0f4", "win-x64": "2d0458fa3dc95948f2101fa9ea0840321e14c117379f422ee4cec8bd802d08b2" } };

export const say = (text: string) => console.log(text);
export const run = (cmd: string, args: string[], cwd = ROOT) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
const isTest = (path: string) => /(\.test\.tsx?|\/src(\/.*)?\/test)$/.test(path);
export function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

/** A folder to work in, beside what comes out: from there it is only renamed. */
export function workFolder(): string {
  mkdirSync(KEPT, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  // What a build left that was broken off.
  for (const name of readdirSync(OUT)) if (name.startsWith(".making-")) rmSync(join(OUT, name), { recursive: true, force: true });
  return mkdtempSync(join(OUT, ".making-"));
}

export function makePage(inside: string): void {
  mkdirSync(inside);
  // Not into frontend/dist: `pnpm start` may be showing that one.
  run(process.execPath, [join(ROOT, "frontend/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", "--outDir", join(inside, "frontend/dist")], join(ROOT, "frontend"));
}

/** The kind of computer the app is made for, in Node's words (`process.platform`, `process.arch`). */
export type Target = { os: NodeJS.Platform; cpu: string };
export const HOST: Target = { os: process.platform, cpu: process.arch };

/** `programs` = of our own, from the root of the repo. `flat` = packages with no links, see copyPackagesFlat. */
export function makeBackend(inside: string, programs: readonly string[] = [], target: Target = HOST, flat = false): void {
  for (const part of ["package.json", "backend/package.json", "backend/src", "shared", "frontend/package.json", "frontend/src", "docs/licences", ...programs]) {
    mkdirSync(dirname(join(inside, part)), { recursive: true });
    copy(join(ROOT, part), join(inside, part), (path) => !isTest(path));
  }
  if (flat) copyPackagesFlat(inside, target);
  else copyPackages(inside, target);
  for (const program of programs) chmodSync(join(inside, program), 0o755);
}

/** What `@electron/packager` is told for every kind of computer. */
export const packing = () =>
  ({
    name: NAME,
    electronVersion: about.devDependencies.electron!,
    // Held against the list in the npm package, which the lockfile pins.
    download: { cacheRoot: join(KEPT, "electron"), checksums: JSON.parse(readFileSync(join(HERE, "node_modules/electron/checksums.json"), "utf8")) as Record<string, string> },
    asar: true,
    prune: false,
    quiet: true,
    appVersion: about.version,
  }) as const;

export const closeDoors = (program: string) =>
  flipFuses(program, {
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

/**
 * Only what the backend needs to run, from what is installed here, so the app has exactly the versions of the lockfile.
 * It keeps pnpm's own layout: every package is there once, and links lead to it.
 */
export function copyPackages(inside: string, target: Target = HOST): void {
  const store = join(ROOT, "node_modules/.pnpm");
  const from = (part: string, names?: string[]) => names ?? Object.keys((JSON.parse(readFileSync(join(ROOT, part, "package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies);
  // Of the page only what artifacts are made with when they are shown (backend/src/artifacts/component.ts).
  const wanted: [string, string[]][] = [["backend", from("backend")], ["frontend", ["react", "react-dom", "@fontsource-variable/geist"]]];
  const seen = new Set<string>();
  const follow = (link: string): void => {
    const id = relative(store, realpathSync(link)).split("/")[0]!;
    // For a Linux without glibc, like Alpine: our Node does not run there either. Claude Code alone would be there twice, 300 MB each.
    if (seen.has(id) || /-musl@/.test(id)) return;
    seen.add(id);
    const beside = join(store, id, "node_modules");
    for (const name of namesIn(beside)) {
      const path = join(beside, name);
      // A link that leads nowhere is a package for another kind of computer; so is one whose package.json names other systems.
      if (lstatSync(path).isSymbolicLink() && existsSync(path) && fits(readManifest(path), target)) follow(path);
    }
    mkdirSync(join(inside, "node_modules/.pnpm", id), { recursive: true });
    copy(beside, join(inside, "node_modules/.pnpm", id, "node_modules"), (path) => !isNotNeeded(path, target) && !isOtherComputers(path, target));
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

/**
 * The same packages as copyPackages, with no links at all, for Windows: its installer can't keep a link and puts a lone
 * copy of the package in its place, whose own packages are then not beside it. So, like npm's layout, every package is
 * a real folder in `inside/node_modules`, and Node finds it by looking up from backend/ and frontend/. A second version
 * of a package goes into the `node_modules` of the one that needs it. Gives back the folders made, each with the
 * package it is a copy of.
 */
export function copyPackagesFlat(inside: string, target: Target = HOST): Map<string, string> {
  const from = (part: string) => Object.keys((JSON.parse(readFileSync(join(ROOT, part, "package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies);
  // A package's own packages are the links beside it in pnpm's store; a part's are the links in its node_modules.
  const needs = (folder: string, names?: string[]) =>
    (names ?? namesIn(folder)).flatMap((name) => {
      const link = join(folder, name);
      if (!lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() || !existsSync(link)) return [];
      const real = realpathSync(link);
      return /-musl@/.test(real) || !fits(readManifest(real), target) ? [] : [{ name, real }];
    });
  const made = new Map<string, string>();
  const todo = [
    { at: join(inside, "backend"), needs: needs(join(ROOT, "backend/node_modules"), from("backend")) },
    // Of the page only what artifacts are made with when they are shown (backend/src/artifacts/component.ts).
    { at: join(inside, "frontend"), needs: needs(join(ROOT, "frontend/node_modules"), ["react", "react-dom", "@fontsource-variable/geist"]) },
  ];
  for (let next = todo.shift(); next; next = todo.shift()) {
    for (const { name, real } of next.needs) {
      // Where Node would find it from here.
      let found: string | undefined;
      for (let up = next.at; ; up = dirname(up)) {
        if (made.has(join(up, "node_modules", name))) found = join(up, "node_modules", name);
        if (found || up === inside) break;
      }
      if (found && made.get(found) === real) continue;
      // Another version is in the way: this one goes nearest to the package that needs it.
      const to = found ? join(next.at, "node_modules", name) : join(inside, "node_modules", name);
      made.set(to, real);
      // pnpm keeps the package at `.pnpm/<id>/node_modules/<name>` and its own packages beside it.
      todo.push({ at: to, needs: needs(dirname(name.startsWith("@") ? dirname(real) : real)) });
    }
  }
  for (const [to, real] of made) {
    mkdirSync(dirname(to), { recursive: true });
    copyReal(real, to, (path) => !isNotNeeded(path, target));
  }
  return made;
}

/** Like copy, but a link becomes a copy of what it leads to. */
function copyReal(from: string, to: string, take: (path: string) => boolean): void {
  if (!take(from) || !existsSync(from)) return;
  const what = statSync(from);
  if (!what.isDirectory()) return copyFileSync(from, to, constants.COPYFILE_FICLONE);
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) copyReal(join(from, name), join(to, name), take);
}

/**
 * What the app would fail on when it starts, in a folder made by copyPackagesFlat: a link that was left (Windows'
 * installer would break it), or a package whose own packages Node can't find from it. Empty when all is well.
 */
export function flatLayoutFaults(inside: string): string[] {
  const faults: string[] = [];
  const packages: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const what = lstatSync(path);
      if (what.isSymbolicLink()) faults.push(`a link is left at ${relative(inside, path)}`);
      else if (what.isDirectory()) {
        const inModules = basename(folder) === "node_modules" || (basename(folder).startsWith("@") && basename(dirname(folder)) === "node_modules");
        if (inModules && !name.startsWith("@") && existsSync(join(path, "package.json"))) packages.push(path);
        walk(path);
      }
    }
  };
  walk(inside);
  for (const folder of packages) {
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      let up = folder;
      while (!existsSync(join(up, "node_modules", name, "package.json")) && up !== inside) up = dirname(up);
      if (!existsSync(join(up, "node_modules", name, "package.json"))) faults.push(`${relative(inside, folder)} needs ${name}, which is not there`);
    }
  }
  return faults;
}

/** Links stay links. The file itself is shared on the disk until one of the two changes; `cpSync` would copy it whole. */
export function copy(from: string, to: string, take: (path: string) => boolean = () => true): void {
  if (!take(from)) return;
  const what = lstatSync(from);
  // A link that leads nowhere, or to a musl package we don't copy (copyPackages skips `-musl@` ids), is left out: the packager would try to stat the missing target.
  if (what.isSymbolicLink()) {
    if (!existsSync(from) || /-musl@/.test(realpathSync(from))) return;
    return symlinkSync(readlinkSync(from), to);
  }
  if (!what.isDirectory()) return copyFileSync(from, to, constants.COPYFILE_FICLONE);
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) copy(join(from, name), join(to, name), take);
}

function namesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((n) => (n === ".bin" ? [] : n.startsWith("@") ? readdirSync(join(folder, n)).map((m) => join(n, m)) : [n]));
}

/** Large, and only for writing code with a package, for finding mistakes in it, or for other computers. Only looks at the path. */
export function isNotNeeded(path: string, target: Target = HOST): boolean {
  if (/\.(map|d\.[cm]?ts|tsbuildinfo)$/.test(path) || path.endsWith("/node_modules/.bin")) return true;
  if (/\/node-pty\/(src|deps|third_party|scripts|node_modules)$/.test(path)) return true;
  // For a Mac and for Windows the program of it is there ready-made, for Linux it is made when it is installed.
  // What was made here for Linux (build/) is of no use on another system; the .pdb files only help a debugger.
  if (target.os === "darwin" || target.os === "win32") {
    const keep = `${target.os}-${target.cpu}`;
    if (new RegExp(`/node-pty/prebuilds/(?!${keep}$)[^/]+$`).test(path) || (target.os !== HOST.os && /\/node-pty\/build$/.test(path)) || /\/node-pty\/prebuilds\/.+\.pdb$/.test(path)) return true;
    return false;
  }
  return /\/node-pty\/(prebuilds|build\/(?!Release$)[^/]+|build\/Release\/(?!pty\.node$)[^/]+)$/.test(path);
}

/** Links to packages that are not here would break the signature. */
function isOtherComputers(path: string, target: Target): boolean {
  if (!lstatSync(path).isSymbolicLink()) return false;
  return !existsSync(path) || !fits(readManifest(path), target);
}

type Manifest = { os?: string[]; cpu?: string[] };
function readManifest(folder: string): Manifest {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Manifest;
  } catch {
    return {};
  }
}

/** The `os` and `cpu` of a package.json against the computer the app is for. "!name" leaves one out. */
export function fits(manifest: Manifest, target: Target): boolean {
  const ok = (list: string[] | undefined, value: string) => {
    if (!list?.length) return true;
    if (list.includes(`!${value}`)) return false;
    const named = list.filter((n) => !n.startsWith("!"));
    return named.length === 0 || named.includes(value);
  };
  return ok(manifest.os, target.os) && ok(manifest.cpu, target.cpu);
}

export async function getNode(kind: keyof typeof NODE.sha256, work: string): Promise<string> {
  const isWin = kind === "win-x64";
  const name = `node-v${NODE.version}-${kind}`;
  const program = join(KEPT, isWin ? `${name}.exe` : name);
  if (existsSync(program)) return program;
  say(`     getting Node ${NODE.version} from nodejs.org`);
  // Windows ships Node as a separate node.exe under SHASUMS256.txt, with its own hash. Other platforms use the tar.
  if (isWin) {
    const r = await fetch(`https://nodejs.org/dist/v${NODE.version}/win-x64/node.exe`);
    if (!r.ok) stop("Node could not be downloaded from nodejs.org. Look at your internet connection and try again.");
    const bytes = Buffer.from(await r.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== NODE.sha256[kind]) stop("The Node that was downloaded is not the one expected. Try again; if it stays so, don't build.");
    writeFileSync(program, bytes);
    return program;
  }
  const r = await fetch(`https://nodejs.org/dist/v${NODE.version}/${name}.tar.xz`);
  if (!r.ok) stop("Node could not be downloaded from nodejs.org. Look at your internet connection and try again.");
  const packed = Buffer.from(await r.arrayBuffer());
  if (createHash("sha256").update(packed).digest("hex") !== NODE.sha256[kind]) stop("The Node that was downloaded is not the one expected. Try again; if it stays so, don't build.");
  const file = join(work, "node.tar.xz");
  writeFileSync(file, packed);
  run("tar", ["-xJf", file, "-C", work, `${name}/bin/node`]);
  rmSync(file);
  renameSync(join(work, name, "bin/node"), program);
  rmSync(join(work, name), { recursive: true });
  return program;
}

export async function bundleMain(to: string): Promise<void> {
  mkdirSync(to);
  // The backend has it already.
  const { rolldown } = createRequire(join(ROOT, "backend/package.json"))("rolldown") as typeof import("../backend/node_modules/rolldown/dist/index.mjs");
  await using bundle = await rolldown({ input: join(HERE, "src/main.ts"), platform: "node", external: ["electron"], logLevel: "warn" });
  await bundle.write({ file: join(to, "main.js"), format: "esm" });
  writeFileSync(join(to, "package.json"), JSON.stringify({ name: "z7-code", productName: NAME, version: about.version, type: "module", main: "main.js" }));
}
