import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, createWriteStream, existsSync, openSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { app } from "electron";
import { type FromDesktop, LINE, type ToDesktop } from "../../shared/desktop.ts";
import { type Linux, startIn } from "./wsl.ts";

/** What stands in the app beside Electron, laid out like the repo. See build.ts. */
export const INSIDE = join(process.resourcesPath, "z7");
const NODE = join(process.resourcesPath, "node");

/** What it was built with (`--data`, `--port`), so an app can open chats that are in another folder. In the app, where no agent can write. */
export function given(): NodeJS.ProcessEnv {
  const file = join(process.resourcesPath, "given.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as NodeJS.ProcessEnv) : {};
}

/** How long it may take to end what agents run, and to write down what they did. */
const CLOSE_MS = 20_000;

/** One that runs, and how the two talk. */
interface Running {
  child: ChildProcess;
  hear(what: (m: ToDesktop) => void): void;
  say(what: FromDesktop): void;
  /** It closes by itself; asked a second time it does not wait for anything. */
  end(): void;
}

function onMac(env: NodeJS.ProcessEnv, log: string): Running {
  const file = openSync(log, "w", 0o600);
  const child = spawn(NODE, [join(INSIDE, "backend/src/index.ts")], {
    cwd: join(INSIDE, "backend"),
    // Reading files of many repos at once must not hold up everything else.
    env: { UV_THREADPOOL_SIZE: "16", ...env, Z7_DESKTOP: "1", Z7_VERSION: app.getVersion(), Z7_PAGE: join(INSIDE, "frontend/dist") },
    stdio: ["ignore", file, file, "ipc"],
  });
  closeSync(file);
  return { child, hear: (what) => void child.on("message", what), say: (what) => void (child.connected && child.send(what, () => {})), end: () => void child.kill("SIGTERM") };
}

/** Linux has no other way to us than the input and output of `wsl.exe`. When that one ends, the backend closes too. */
function inLinux(linux: Linux, log: string): Running {
  const child = startIn(linux);
  const file = createWriteStream(log, { mode: 0o600 });
  const heard: ((m: ToDesktop) => void)[] = [];
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (!line.startsWith(LINE)) return void file.write(`${line}\n`);
    try {
      const m = JSON.parse(line.slice(LINE.length)) as ToDesktop;
      for (const hear of heard) hear(m);
    } catch {
      file.write(`${line}\n`);
    }
  });
  child.stderr!.on("data", (text: Buffer) => file.write(text));
  child.once("close", () => file.end());
  child.stdin!.on("error", () => {});
  const say = (what: FromDesktop) => void (child.stdin!.writable && child.stdin!.write(`${what}\n`));
  return { child, hear: (what) => void heard.push(what), say, end: () => say("stop") };
}

/** The same backend `pnpm start` runs, in a Node of its own. */
export class Backend {
  private running: Running | undefined;
  private closing = false;
  private ready = false;
  private told: (n: number | null) => void = () => {};
  /** It ended and nobody asked it to. */
  onGone: () => void = () => {};

  /** Gives its port. Throws with words for the user. `linux` = where it is on Windows. */
  async start(env: NodeJS.ProcessEnv, dataDir: string, linux?: Linux): Promise<number> {
    const log = join(dataDir, "app.log");
    if (existsSync(log)) renameSync(log, `${log}.old`);
    this.closing = this.ready = false;
    const running = (this.running = linux ? inLinux(linux, log) : onMac(env, log));
    const { child } = running;
    const port = await new Promise<number>((ready, no) => {
      running.hear((m) => ("ready" in m ? ready(m.ready) : "problem" in m ? no(new Error(m.problem)) : this.told(m.atWork)));
      child.once("error", () => no(new Error("A part of the app is missing. Install it again.")));
      child.once("exit", () => no(new Error(`It ended while starting. What it said is in ${log}.`)));
    });
    this.ready = true;
    const gone = () => {
      if (!this.closing) this.onGone();
    };
    if (isGone(child)) gone();
    else child.once("exit", gone);
    return port;
  }

  /** In how many chats an agent is at work; null = it doesn't say. */
  atWork(): Promise<number | null> {
    const { running } = this;
    if (!running || isGone(running.child) || !this.ready) return Promise.resolve(0);
    return new Promise((done) => {
      const timer = setTimeout(() => done(null), 3000);
      this.told = (n) => {
        clearTimeout(timer);
        done(n);
      };
      running.child.once("exit", () => this.told(0));
      running.say("atWork?");
    });
  }

  async stop(): Promise<void> {
    const { running } = this;
    this.closing = true;
    if (!running || isGone(running.child)) return;
    const gone = new Promise<true>((done) => running.child.once("exit", () => done(true)));
    const within = (ms: number) => Promise.race([gone, new Promise<false>((r) => setTimeout(() => r(false), ms))]);
    running.end();
    if (await within(CLOSE_MS)) return;
    // The second time it does not wait, but still ends what it started (backend/src/lib/quit.ts).
    running.end();
    if (await within(5000)) return;
    running.child.kill("SIGKILL");
    await gone;
  }
}
const isGone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
