import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { system32 } from "../lib/powershell.ts";
import { realPath } from "../lib/realPath.ts";

export interface Part {
  from: string;
  /** Of exactly this file, `sha512-` in base64 or `sha256:` in hex. Anything else is not used. */
  sum: string;
  /** Where in the helper's folder it goes. */
  to: string;
  /** A .zip with the program at its top; else a .tgz with one folder around everything. */
  zip?: boolean;
}

/** A program that is not part of the app: fetched when it is needed for the first time, once. */
export class Helper {
  private readonly folder: string;
  private readonly program: string;
  /** Null = there is none for this computer. */
  private readonly parts: readonly Part[] | null;
  private coming: Promise<string | null> | null = null;
  private failedAt = 0;

  constructor(folder: string, program: string, parts: readonly Part[] | null) {
    this.folder = folder;
    this.program = program;
    this.parts = parts;
  }

  /** The program in it, when it is there already. */
  here = (): string | null => (this.parts !== null && existsSync(join(this.folder, this.program)) ? join(this.folder, this.program) : null);
  isComing = (): boolean => this.coming !== null;

  /** Null = it can't be had now. Tried again after some minutes. */
  get(): Promise<string | null> {
    const here = this.here();
    if (here) return Promise.resolve(here);
    if (this.parts === null || (this.coming === null && Date.now() - this.failedAt < 5 * 60_000)) return Promise.resolve(null);
    this.coming ??= this.bring(this.parts)
      .catch((err: unknown) => {
        console.error(`${this.folder} could not be fetched`, err);
        this.failedAt = Date.now();
        return null;
      })
      .finally(() => (this.coming = null));
    return this.coming;
  }

  private async bring(parts: readonly Part[]): Promise<string> {
    const half = `${this.folder}.${randomUUID().slice(0, 8)}`;
    mkdirSync(half, { recursive: true });
    try {
      await Promise.all(
        parts.map(async ({ from, sum, to, zip }, i) => {
          const res = await fetch(from, { signal: AbortSignal.timeout(120_000) });
          if (!res.ok) throw new Error(`the answer was ${res.status}`);
          const bytes = Buffer.from(await res.arrayBuffer());
          if (!isIt(bytes, sum)) throw new Error("this is not the file it should be");
          const [packed, into] = [join(half, zip ? `${i}.zip` : `${i}.tgz`), join(half, to)];
          mkdirSync(into, { recursive: true });
          writeFileSync(packed, bytes);
          const r = await exec(TAR, unpackArgs(packed, zip === true), { cwd: into });
          if (r.code !== 0) throw new Error(r.stderr.slice(0, 500));
          rmSync(packed);
        }),
      );
      if (!existsSync(join(half, this.program))) throw new Error("the program is not in it");
      if (!existsSync(this.folder)) renameSync(half, this.folder);
    } finally {
      rmSync(half, { recursive: true, force: true });
    }
    return join(this.folder, this.program);
  }
}

/** Windows' own tar reads a .zip too. Not one of Git in PATH: that one can't. */
const TAR = process.platform === "win32" ? system32("tar.exe") : "tar";
export const unpackArgs = (packed: string, zip: boolean): string[] => (zip ? ["-xf", packed] : ["-xzf", packed, "--strip-components", "1"]);

const isIt = (bytes: Buffer, sum: string): boolean => (sum.startsWith("sha256:") ? `sha256:${createHash("sha256").update(bytes).digest("hex")}` : `sha512-${createHash("sha512").update(bytes).digest("base64")}`) === sum;

export interface Helpers {
  /** Names, types and imports of Python (Pyright, MIT), about 20 MB. */
  pyright: Helper;
  /** Code rules for Python (Ruff, MIT), about 10 MB. For projects that have none of their own. */
  ruff: Helper;
  /** Code rules for JavaScript and TypeScript (Oxlint, MIT), about 5 MB. For projects without ESLint. */
  oxlint: Helper;
}

const PYRIGHT = "1.1.414";
const RUFF = "0.17.8";
const RUFF_SUMS: Record<string, [name: string, sum: string]> = {
  "darwin-arm64": ["aarch64-apple-darwin", "4a03725c823daa642e533db3a50b8d76b11149626ec39b0bcc1ad4b356704f5b"],
  "darwin-x64": ["x86_64-apple-darwin", "5e195932481573e33ff329a081bf115d0f6aa551d81375810e6a23dcdedf6fb4"],
  "linux-x64": ["x86_64-unknown-linux-musl", "fdd7fac9ac7658db5c045c6683438e08e3f524f9bad68ed7e898b96e3915b96e"],
  "linux-arm64": ["aarch64-unknown-linux-musl", "4c2f3c40d424e66fb888fad9b4fdae1f08459f45ddd09bb5b517cbdeac41e2aa"],
  "win32-x64": ["x86_64-pc-windows-msvc", "ed862f3aa59beac013c20006dc283b2b8db9ffe2eae04d2fbe36e2ada9c2bed0"],
  "win32-arm64": ["aarch64-pc-windows-msvc", "fddc23e264ebc264a3cb9bd756de5790aebf207537a21c29b135e8895dedf6b3"],
};
const OXLINT = "1.100.0";
const OXLINT_SUMS: Record<string, [name: string, sum: string]> = {
  "darwin-arm64": ["darwin-arm64", "mvGRsD//gHfd2dm+OVzg2AwkIZ9vALyvuILlEq/0ffarsabUt8KjeRhIBlhUcreeDUHD2huc6/34o3bnttB0/g=="],
  "darwin-x64": ["darwin-x64", "J99xY4p1P3f+wAMsHOjqk6EBl+RBkG7kxjBiHNZNFzUMpowOmayjy3+mPbDFQwegv5qf1dAyANcfyQXIB5XnvQ=="],
  "linux-x64": ["linux-x64-gnu", "N7f+W9ZaMYWieMmddqb5jexOiJMgS+tiroCaQq6JjlIDHFsjJp6C+EKpi4pDj6qnxcLr7rDw7sE0wQL1b2m+tg=="],
  "linux-arm64": ["linux-arm64-gnu", "k+y6SVvT5LyxExAWeGCVOTwESwchMnOUnHIv4wOMJD/kZVUYe7xF5Sv4aLR+isRM+vtsHwL+eMJcrvlx2ewjWg=="],
  "win32-x64": ["win32-x64-msvc", "SZuxZpXZpK80I6aLa4YzV3U7CQwTpaw9yMLa0Gf7MDxD+qO3TMFbM2yZtAdiF/4SR00rYQbJN0jeg6JHf2jxCQ=="],
  "win32-arm64": ["win32-arm64-msvc", "7y+X2ls5l5vvtQFUkXCD46YS1vtfmi/jLqE85Dqf5dW9VirO93CHmNcqSE8GZhaJSIoynnxseUz7TvK1gNus0Q=="],
};

export function helpersIn(dataDir: string, computer = `${process.platform}-${process.arch}`): Helpers {
  const at = (name: string) => join(realPath(dataDir), "helpers", name);
  const npm = "https://registry.npmjs.org";
  const ruff = RUFF_SUMS[computer];
  const ox = OXLINT_SUMS[computer];
  return {
    pyright: new Helper(at(`pyright-${PYRIGHT}`), "langserver.index.js", [{ from: `${npm}/pyright/-/pyright-${PYRIGHT}.tgz`, sum: "sha512-FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==", to: "." }]),
    // For Windows a .zip with ruff.exe alone in it.
    ruff: computer.startsWith("win32-")
      ? new Helper(at(`ruff-${RUFF}`), "ruff.exe", ruff ? [{ from: `https://github.com/astral-sh/ruff/releases/download/${RUFF}/ruff-${ruff[0]}.zip`, sum: `sha256:${ruff[1]}`, to: ".", zip: true }] : null)
      : new Helper(at(`ruff-${RUFF}`), "ruff", ruff ? [{ from: `https://github.com/astral-sh/ruff/releases/download/${RUFF}/ruff-${ruff[0]}.tar.gz`, sum: `sha256:${ruff[1]}`, to: "." }] : null),
    oxlint: new Helper(at(`oxlint-${OXLINT}`), "bin/oxlint", ox ? [
      { from: `${npm}/oxlint/-/oxlint-${OXLINT}.tgz`, sum: "sha512-H4qvhfPkVKiO5sA2WH3eE9u2fqd+222aNgyY4lAH7RxtantE5LC1XR47lS6nvD53OTFADyifrVwMB2/+GIiymA==", to: "." },
      { from: `${npm}/@oxlint/binding-${ox[0]}/-/binding-${ox[0]}-${OXLINT}.tgz`, sum: `sha512-${ox[1]}`, to: `node_modules/@oxlint/binding-${ox[0]}` },
    ] : null),
  };
}
/** Nothing is ever fetched. */
export const noHelpers = (): Helpers => ({ pyright: new Helper("/", "x", null), ruff: new Helper("/", "x", null), oxlint: new Helper("/", "x", null) });
