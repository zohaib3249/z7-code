import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Row = Record<string, unknown>;

/** A made-up session of Claude Code, with the rows it writes itself. */
export class FakeSessionFile {
  readonly id = randomUUID();
  readonly rows: Row[] = [];
  readonly cwd: string;
  private readonly more: Row;
  private last: string | null = null;
  private at: number;
  private prompts = 0;

  constructor(cwd: string, more: Row = {}, at = Date.parse("2026-12-20T09:00:00Z")) {
    this.cwd = cwd;
    this.more = more;
    this.at = at;
  }

  /** `parent` = goes on from there instead of from the last row. */
  add(row: Row, parent: string | null = this.last): string {
    const uuid = (row.uuid as string | undefined) ?? randomUUID();
    this.rows.push({ parentUuid: parent, isSidechain: false, timestamp: new Date((this.at += 1000)).toISOString(), userType: "external", entrypoint: "cli", cwd: this.cwd, sessionId: this.id, version: "2.1.341", gitBranch: "main", ...this.more, ...row, uuid });
    if (row.isSidechain !== true) this.last = uuid;
    return uuid;
  }
  note(row: Row): void {
    this.rows.push({ ...row, sessionId: this.id });
  }
  asks(content: unknown, parent?: string | null): string {
    return this.add({ type: "user", message: { role: "user", content }, turnPosition: { promptIndex: this.prompts++ } }, parent);
  }
  says(text: string, id = `msg_${randomUUID()}`): string {
    return this.add({ type: "assistant", message: { id, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], stop_reason: "end_turn" } });
  }
  uses(id: string, name: string, input: Row, message = `msg_${randomUUID()}`): string {
    return this.add({ type: "assistant", message: { id: message, role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" } });
  }
  gets(id: string, content: unknown, more: Row = {}, parent?: string): string {
    return this.add({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...more }, parent);
  }

  text(): string {
    return this.rows.map((r) => `${JSON.stringify(r)}\n`).join("");
  }
  /** Where Claude Code would keep it. */
  save(claude: string, text = this.text()): string {
    const name = this.cwd.replace(/[^a-zA-Z0-9]/g, "-");
    const folder = join(claude, "projects", name.length > 200 ? `${name.slice(0, 200)}-9vzfwz` : name);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${this.id}.jsonl`);
    writeFileSync(path, text);
    return path;
  }
}
