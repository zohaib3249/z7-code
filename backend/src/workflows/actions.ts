import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { realPath } from "../lib/realPath.ts";
import { system } from "../system/index.ts";
import { moveVenv } from "./code.ts";
import type { Job, StepOut } from "./job.ts";
import { best, find, versionOf } from "./versions.ts";

// The actions most workflows are made of, done by the app itself with what is on this computer. The version behind the
// @ makes no difference. One that is not here is left out, and the run says so.

type Given = Record<string, string>;
export type Action = (job: Job, given: Given, env: Record<string, string>) => Promise<StepOut>;

const OK: StepOut = { ok: true };
const yes = (v: string | undefined) => /^true$/i.test(v ?? "");
const missing = (what: string, name: string): StepOut => ({ ok: false, note: `${what} is not on this computer. Install it${system.places.installExample(name)}, then run it again.` });

/** Inside the job's own folder, or it is not taken. */
function inJob(job: Job, path: string): string | null {
  const full = path.startsWith("~") ? join(job.home, path.slice(1)) : system.isFullPath(path) ? path : join(job.workspace, path);
  const real = realPath(full);
  const own = realPath(job.given.root);
  return real === own || real.startsWith(own + sep) ? full : null;
}
/** Of a file that says which version is wanted. */
function read(job: Job, path: string | undefined): string {
  const full = path ? inJob(job, path) : null;
  if (full === null || !existsSync(full)) return "";
  const text = readFileSync(full, "utf8");
  if (full.endsWith("package.json")) {
    const p = JSON.parse(text) as { volta?: { node?: string }; engines?: { node?: string } };
    return p.volta?.node ?? p.engines?.node ?? "";
  }
  if (full.endsWith(".toml")) return /^\s*requires-python\s*=\s*["']([^"']+)/m.exec(text)?.[1] ?? "";
  if (full.endsWith("go.mod")) return /^go\s+(\S+)/m.exec(text)?.[1] ?? "";
  return (/^(?:python|nodejs|java|golang)\s+(\S+)/m.exec(text)?.[1] ?? text.split("\n")[0]!).trim();
}

const checkout: Action = async (job, given) => {
  const { repository, path = "", ref = "", submodules } = given;
  const { code } = job;
  if (repository && repository.toLowerCase() !== code.repo.toLowerCase()) return { ok: true, notHere: `It wants the code of ${repository}. Only the code of this repo is here.` };
  const to = inJob(job, path);
  if (to === null) return { ok: false, note: `“${path}” is outside of the job’s folder.` };
  mkdirSync(to, { recursive: true });
  if (!(await system.files.copyFolder(code.folder, to, { into: true, signal: job.stepSignal }))) return { ok: false, note: "The code could not be copied. Check that there is room on the disk, then run it again." };
  job.line("out", `${code.branch} at ${code.sha.slice(0, 7)}${code.unsaved > 0 ? `, with ${code.unsaved} ${code.unsaved === 1 ? "file" : "files"} that ${code.unsaved === 1 ? "is" : "are"} not committed` : ""}`);
  if (code.envs.length > 0) job.line("out", `${code.picked ? "Starts with the environments you picked" : "Starts with what is installed in the branch's folder"}: ${code.envs.map((e) => e.name).join(", ")}`);
  else if (code.picked) job.line("out", "Starts with nothing installed, as you picked");
  // What the user picked of this computer also answers to its plain name in every step.
  if (code.use.python) {
    for (const as of ["python", "python3"]) link(job, code.use.python, as);
    const version = await versionOf("python", code.use.python);
    if (version !== null) job.python ??= { program: code.use.python, version };
  }
  if (code.use.node) {
    link(job, code.use.node, "node");
    for (const name of ["npm", "npx"]) {
      const with_ = system.places.programFiles(name).flatMap((f) => [join(dirname(code.use.node!), f), join(dirname(realPath(code.use.node!)), f)]).find(existsSync);
      if (with_) link(job, with_, name);
    }
  }
  for (const env of code.envs) {
    if (env.kind === "python") {
      moveVenv([env.from, join(code.folder, env.name)], join(to, env.name));
      job.venvs.push(join(to, env.name));
      if (job.python) await onPython(job, join(to, env.name));
    }
    // What the user picked runs by its name: python, pip, pytest, or a program of a package.
    if (!code.picked) continue;
    job.addPath(env.kind === "node" ? join(to, env.name, ".bin") : system.places.envBin(join(to, env.name)));
    if (env.kind === "python") job.env.VIRTUAL_ENV ??= join(to, env.name);
  }
  const other = ref !== "" && ![code.sha, code.branch, `refs/heads/${code.branch}`].includes(ref) && !ref.startsWith("refs/pull/");
  if (other) job.line("warning", `It asks for “${ref}”. It got the branch you picked.`);
  if (submodules && submodules !== "false") job.line("warning", "Repos inside this one are not brought along.");
  return { ok: true, outputs: { ref: `refs/heads/${code.branch}`, commit: code.sha } };
};

/** One that is not on the path under its own name is linked into the job's folder. */
function link(job: Job, program: string, as: string): void {
  system.places.programLink(program, job.bin, as);
}
const other = (job: Job, what: string, wanted: string, got: string): string => {
  const words = `${what} ${wanted} is not on this computer. It runs with ${got}.`;
  job.line("warning", words);
  return words;
};

const node: Action = async (job, given) => {
  const wanted = given["node-version"] || read(job, given["node-version-file"]);
  const picked = job.code.use.node;
  const pickedVersion = picked === undefined ? null : await versionOf("node", picked);
  const found = picked !== undefined && pickedVersion !== null ? { program: picked, version: pickedVersion, exact: true } : await best("node", wanted);
  if (!found) return missing("Node", "node");
  if (picked !== undefined && pickedVersion !== null) job.line("out", `Runs with the Node you picked${wanted ? `, in place of ${wanted}` : ""}.`);
  const folder = dirname(realPath(found.program));
  link(job, found.program, "node");
  for (const name of ["npm", "npx"]) {
    const with_ = system.places.programFiles(name).flatMap((f) => [join(dirname(found.program), f), join(folder, f)]).find(existsSync);
    if (with_) link(job, with_, name);
  }
  job.line("out", `Node ${found.version}`);
  return { ok: true, outputs: { "node-version": `v${found.version}`, "cache-hit": "false" }, ...(found.exact ? {} : { note: other(job, "Node", wanted, found.version) }) };
};

const python: Action = async (job, given) => {
  // Several may stand there, one a line. The last one is the one that is used.
  const wanted = (given["python-version"] ?? "").trim().split("\n").at(-1)!.trim() || read(job, given["python-version-file"]);
  const picked = job.code.use.python;
  const pickedVersion = picked === undefined ? null : await versionOf("python", picked);
  const found = picked !== undefined && pickedVersion !== null ? { program: picked, version: pickedVersion, exact: true } : await best("python", wanted);
  if (!found) return missing("Python", "python");
  if (picked !== undefined && pickedVersion !== null) job.line("out", `Runs with the Python you picked${wanted ? `, in place of ${wanted}` : ""}.`);
  // Its own packages, so nothing lands in the ones of this computer.
  const own = join(job.given.root, `_python${found.version}`);
  if (!existsSync(own) && (await job.exec(found.program, ["-m", "venv", own])) !== 0) return { ok: false, note: `Python ${found.version} could not be set up. The lines above say why.` };
  job.addPath(system.places.envBin(own));
  Object.assign(job.env, { pythonLocation: own, Python_ROOT_DIR: own });
  job.line("out", `Python ${found.version}`);
  job.python = { program: found.program, version: found.version };
  for (const venv of job.venvs) await onPython(job, venv);
  return { ok: true, outputs: { "python-version": found.version, "python-path": system.places.envProgram(own, "python"), "cache-hit": "false" }, ...(found.exact ? {} : { note: other(job, "Python", wanted, found.version) }) };
};

/**
 * A venv copied from the user's folder was made with their Python, maybe another one than the job's. Left so, a new
 * `python -m venv` over it mixes the two, and Python can't load even its own parts. Same minor version: it is put onto the
 * job's Python, its packages stay. Another one: they would not fit, so it goes and the job makes its own.
 */
async function onPython(job: Job, venv: string): Promise<void> {
  const { program, version } = job.python!;
  const name = relative(job.workspace, venv) || venv;
  const made = /^version(?:_info)?\s*=\s*(\d+\.\d+)/m.exec(readIn(join(venv, "pyvenv.cfg")))?.[1];
  const minor = version.split(".").slice(0, 2).join(".");
  if (made === minor) {
    // Links to the user's Python stay otherwise: venv only makes those that are missing.
    const bin = system.places.envBin(venv);
    for (const f of readdirSync(bin, { withFileTypes: true }).filter((e) => /^python(\d(\.\d+)?)?$/.test(e.name) || /^pythonw?\.exe$/i.test(e.name))) rmSync(join(bin, f.name), { force: true });
    if ((await job.exec(program, ["-m", "venv", "--upgrade", venv], { hidden: true })) === 0) return void job.line("out", `${name} now works with Python ${version}, with its packages.`);
  }
  rmSync(venv, { recursive: true, force: true });
  job.line("out", made === undefined || made === minor ? `${name} from your folder could not be used with Python ${version}, so the job makes its own.` : `${name} from your folder was made with Python ${made}, and this job uses ${version}, so the job makes its own.`);
}
const readIn = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const java: Action = async (job, given) => {
  const wanted = given["java-version"] || read(job, given["java-version-file"]);
  const found = await best("java", wanted);
  if (!found) return missing("Java", "openjdk");
  const home = dirname(dirname(realPath(found.program)));
  job.env.JAVA_HOME = home;
  job.addPath(join(home, "bin"));
  job.line("out", `Java ${found.version}`);
  return { ok: true, outputs: { version: found.version, path: home }, ...(found.exact ? {} : { note: other(job, "Java", wanted, found.version) }) };
};

const go: Action = async (job, given) => {
  const wanted = given["go-version"] || (given["go-version-file"] ? `>=${read(job, given["go-version-file"])}` : "");
  const found = await best("go", wanted);
  if (!found) return missing("Go", "go");
  link(job, found.program, "go");
  job.addPath(join(job.home, "go/bin"));
  job.line("out", `Go ${found.version}`);
  return { ok: true, outputs: { "go-version": found.version, "cache-hit": "false" }, ...(found.exact ? {} : { note: other(job, "Go", wanted, found.version) }) };
};

/** It only has to be there. */
const has = (what: string, program: string, name: string, then?: Action): Action => async (job, given, env) => {
  const at = find(program);
  if (at === null) return missing(what, name);
  await job.exec(program, ["--version"]);
  return then ? then(job, given, env) : OK;
};

const flutter: Action = async (job) => {
  const at = find("flutter");
  if (at === null) return missing("Flutter", "--cask flutter");
  const home = dirname(dirname(realPath(at)));
  job.addPath(join(home, "bin"));
  job.env.FLUTTER_ROOT = home;
  return { ok: true, outputs: { "cache-hit": "false" } };
};

/** Packages of earlier runs are on this computer anyway. */
const cache: Action = async (job) => {
  job.line("out", "Not needed here: what was downloaded before is still on this computer.");
  return { ok: true, outputs: { "cache-hit": "false", "cache-matched-key": "" } };
};

const upload: Action = async (job, given) => {
  const name = (given.name || "artifact").replace(/[/\\:*?"<>|]/g, "-").replace(/^\.+/, "") || "artifact";
  const lines = (given.path ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const not = lines.filter((l) => l.startsWith("!")).map((l) => l.slice(1).trim());
  const wanted = lines.filter((l) => !l.startsWith("!"));
  const rel = (p: string) => (p.startsWith("~") ? join(job.home, p.slice(1)) : p.startsWith("/") ? p : join(job.workspace, p));
  const left = new Set(not.flatMap((p) => globSync(rel(p))));
  const found = [...new Set(wanted.flatMap((p) => (/[*?[]/.test(p) ? globSync(rel(p)) : existsSync(rel(p)) ? [rel(p).replace(/\/+$/, "")] : [])))].filter((p) => !left.has(p) && inJob(job, p) !== null);
  // What is in a folder that is taken goes along with it.
  const top = found.filter((p) => !found.some((q) => q !== p && p.startsWith(`${q}/`) && statSync(q).isDirectory()));
  if (top.length === 0) {
    const words = `Nothing was found at ${wanted.join(", ") || "the given path"}.`;
    job.line(given["if-no-files-found"] === "error" ? "error" : "warning", words);
    return given["if-no-files-found"] === "error" ? { ok: false, note: words } : { ok: true, note: words };
  }
  const single = top.length === 1 && wanted.length === 1 && !/[*?[]/.test(wanted[0]!);
  const base = single && statSync(top[0]!).isDirectory() ? top[0]! : common(top.map((p) => dirname(p)));
  const to = join(job.given.files, name);
  mkdirSync(to, { recursive: true });
  const list = join(job.temp, `files-${Date.now()}`);
  const skip = join(job.temp, `not-${Date.now()}`);
  writeFileSync(list, top.map((p) => `./${relative(base, p)}\n`).join(""));
  writeFileSync(skip, [...left].filter((p) => p.startsWith(`${base}/`)).map((p) => `./${relative(base, p)}\n`).join(""));
  // As the job itself: it can't put in what it may not read.
  const code = await job.exec("bash", ["-c", 'set -o pipefail; tar -C "$1" -X "$4" -cf - -T "$2" | tar -C "$3" -xf -', "bash", base, list, to, skip]);
  if (code !== 0) return { ok: false, note: `“${name}” could not be kept. The lines above say why.` };
  job.line("out", `Kept as “${name}”.`);
  return { ok: true, outputs: { "artifact-id": name, "artifact-url": "" } };
};
const common = (folders: readonly string[]): string => folders.reduce((a, b) => {
  let at = a;
  while (b !== at && !b.startsWith(`${at}/`) && at !== "/") at = dirname(at);
  return at;
});

const download: Action = async (job, given) => {
  const all = existsSync(job.given.files) ? readdirSync(job.given.files) : [];
  const like = given.pattern ? new RegExp(`^${given.pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`) : null;
  const names = given.name ? all.filter((n) => n === given.name) : like ? all.filter((n) => like.test(n)) : all;
  if (given.name && names.length === 0) return { ok: false, note: `No job of this run kept anything called “${given.name}”.` };
  const to = inJob(job, given.path ?? "");
  if (to === null) return { ok: false, note: `“${given.path}” is outside of the job’s folder.` };
  for (const name of names) {
    const into = given.name || yes(given["merge-multiple"]) ? to : join(to, name);
    if ((await job.exec("bash", ["-c", 'mkdir -p "$2" && cp -R "$1/." "$2"', "bash", join(job.given.files, name), into])) !== 0) return { ok: false, note: `“${name}” could not be copied. The lines above say why.` };
    job.line("out", `“${name}” is in ${relative(job.workspace, into) || "the job’s folder"}.`);
  }
  return { ok: true, outputs: { "download-path": to } };
};

const pnpm: Action = has("pnpm", "pnpm", "pnpm", async (job, given, env) => {
  if (!given.run_install || given.run_install === "false" || given.run_install === "null") return OK;
  const code = await job.exec("pnpm", ["install"], { env });
  return code === 0 ? OK : { ok: false, note: `“pnpm install” ended with error ${code}.` };
});
const ruby: Action = has("Ruby", "ruby", "ruby", async (job, given, env) => {
  if (!yes(given["bundler-cache"])) return OK;
  job.env.BUNDLE_PATH = join(job.given.root, "_gems");
  const code = await job.exec("bundle", ["install"], { env });
  return code === 0 ? OK : { ok: false, note: `“bundle install” ended with error ${code}.` };
});

export const ACTIONS: Readonly<Record<string, Action>> = {
  "actions/checkout": checkout,
  "actions/setup-node": node,
  "actions/setup-python": python,
  "actions/setup-java": java,
  "actions/setup-go": go,
  "actions/cache": cache,
  "actions/cache/restore": cache,
  "actions/cache/save": cache,
  "swatinem/rust-cache": cache,
  "actions/upload-artifact": upload,
  "actions/upload-pages-artifact": (job, given, env) => upload(job, { ...given, name: given.name || "github-pages", path: given.path || "_site" }, env),
  "actions/download-artifact": download,
  "pnpm/action-setup": pnpm,
  "oven-sh/setup-bun": has("Bun", "bun", "oven-sh/bun/bun"),
  "denoland/setup-deno": has("Deno", "deno", "deno"),
  "astral-sh/setup-uv": has("uv", "uv", "uv"),
  "snok/install-poetry": has("Poetry", "poetry", "poetry"),
  "abatilo/actions-poetry": has("Poetry", "poetry", "poetry"),
  "ruby/setup-ruby": ruby,
  "dtolnay/rust-toolchain": has("Rust", "cargo", "rust"),
  "actions-rs/toolchain": has("Rust", "cargo", "rust"),
  "gradle/actions/setup-gradle": cache,
  "gradle/gradle-build-action": cache,
  "gradle/actions/wrapper-validation": cache,
  "subosito/flutter-action": flutter,
};

/** For the user: why an action of others is left out. */
export function whyNot(name: string): string {
  if (/^docker|^docker:|kaniko|buildx|\/setup-(kustomize|kubectl|helm)|trivy/.test(name)) return "It needs Docker or a cluster.";
  if (/aws|azure|google-github|databricks|gcloud|deploy|publish|release|ssh|slack|notify|pages|cloudflare|vercel|netlify|firebase|heroku|discord|telegram/.test(name)) return "It signs in or sends something out. That only happens on GitHub.";
  if (/codecov|coverage|sonar|comment|labeler|stale|github-script|reviewdog|suggester|clippy-action|create-pull-request|git-auto-commit/.test(name)) return "It writes to GitHub or another service. That only happens on GitHub.";
  return "Z7 Code can’t do this action itself.";
}
