import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { realPath } from "../lib/realPath.ts";

const VERSION = "1.1.414";
const FROM = `https://registry.npmjs.org/pyright/-/pyright-${VERSION}.tgz`;
/** Of exactly this file. Anything else is not used. */
const SUM = "FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==";

/** The helper for Python (Pyright, MIT). About 20 MB, so it is fetched when the first Python file is opened, once. */
export class Pyright {
  private readonly folder: string;
  private readonly from: string;
  private readonly sum: string;
  private coming: Promise<string | null> | null = null;
  private failedAt = 0;

  constructor(dataDir: string, { from = FROM, sum = SUM } = {}) {
    this.folder = join(realPath(dataDir), "helpers", `pyright-${VERSION}`);
    this.from = from;
    this.sum = sum;
  }

  /** Its folder, when it is there already. */
  here = (): string | null => (existsSync(join(this.folder, "langserver.index.js")) ? this.folder : null);
  isComing = (): boolean => this.coming !== null;

  /** Null = it can't be had now. Tried again after some minutes. */
  get(): Promise<string | null> {
    const here = this.here();
    if (here) return Promise.resolve(here);
    if (this.coming === null && Date.now() - this.failedAt < 5 * 60_000) return Promise.resolve(null);
    this.coming ??= this.bring()
      .catch((err: unknown) => {
        console.error("the helper for Python could not be fetched", err);
        this.failedAt = Date.now();
        return null;
      })
      .finally(() => (this.coming = null));
    return this.coming;
  }

  private async bring(): Promise<string> {
    const res = await fetch(this.from, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`the answer was ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (createHash("sha512").update(bytes).digest("base64") !== this.sum) throw new Error("this is not the file it should be");
    const half = `${this.folder}.${randomUUID().slice(0, 8)}`;
    mkdirSync(half, { recursive: true });
    try {
      writeFileSync(join(half, "p.tgz"), bytes);
      const r = await exec("tar", ["-xzf", "p.tgz", "--strip-components", "1"], { cwd: half });
      if (r.code !== 0) throw new Error(r.stderr.slice(0, 500));
      rmSync(join(half, "p.tgz"));
      if (!existsSync(this.folder)) renameSync(half, this.folder);
    } finally {
      rmSync(half, { recursive: true, force: true });
    }
    return this.folder;
  }
}
