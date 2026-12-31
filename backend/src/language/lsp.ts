import type { ChildProcess } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { relative } from "node:path";
import type { FileChanges, Span, TextChange } from "../../../shared/language.ts";
import { Rpc } from "./rpc.ts";

export interface LspRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}
export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: number | string;
  codeDescription?: { href: string };
  source?: string;
  message: string | { value: string };
  tags?: number[];
}
interface LspEdit {
  range: LspRange;
  newText: string;
}
export interface WorkspaceEdit {
  changes?: Record<string, LspEdit[]>;
  documentChanges?: ({ textDocument: { uri: string }; edits: LspEdit[] } | { kind: string })[];
}
export interface CodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: unknown;
  edit?: WorkspaceEdit;
  command?: string | { command: string; arguments?: unknown[] };
  arguments?: unknown[];
  data?: unknown;
}
interface Capabilities {
  diagnosticProvider?: unknown;
  semanticTokensProvider?: { legend: { tokenTypes: string[]; tokenModifiers: string[] }; full?: unknown };
  codeActionProvider?: boolean | { resolveProvider?: boolean };
  completionProvider?: { resolveProvider?: boolean };
  documentFormattingProvider?: unknown;
  renameProvider?: unknown;
  signatureHelpProvider?: unknown;
  implementationProvider?: unknown;
  typeDefinitionProvider?: unknown;
}

export const spanOf = (r: LspRange): Span => [r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1];
export const rangeOf = ([line, column, endLine, endColumn]: Span): LspRange => ({ start: { line: line - 1, character: column - 1 }, end: { line: endLine - 1, character: endColumn - 1 } });
export const changesOf = (edits: readonly LspEdit[]): TextChange[] => edits.map((e) => ({ at: spanOf(e.range), text: e.newText }));

/** A server says several times what it finds: first the quick things. After this long without more it is done. */
const SETTLED_MS = 250;
const TOKENS = ["namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember", "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "decorator"];

export interface StartWith {
  child: ChildProcess;
  root: string;
  /** What the server is told at the start. */
  options?: unknown;
  /** Its settings, by the name it asks for. */
  settings: (section: string) => unknown;
}

/** One running language server and the files it has open. Paths are inside of `root`. */
export class LanguageServer {
  readonly root: string;
  readonly child: ChildProcess;
  private readonly rpc: Rpc;
  private can: Capabilities = {};
  private readonly open = new Map<string, { version: number; text: string }>();
  private readonly found = new Map<string, { at: number; list: LspDiagnostic[] }>();
  private readonly asked = new Map<string, number>();
  private readonly waiting = new Set<() => void>();
  private edits: WorkspaceEdit[] | null = null;
  readonly ready: Promise<void>;
  ended = false;

  constructor({ child, root, options, settings }: StartWith) {
    this.root = root;
    this.child = child;
    this.rpc = new Rpc(child);
    child.on("exit", () => this.end());
    child.on("error", () => this.end());
    this.rpc.answers = (method, params) => {
      if (method === "workspace/configuration") return (params as { items: { section?: string }[] }).items.map((i) => settings(i.section ?? "") ?? null);
      if (method === "workspace/workspaceFolders") return [{ uri: pathToFileURL(root).href, name: "project" }];
      if (method === "workspace/applyEdit") {
        this.edits?.push((params as { edit: WorkspaceEdit }).edit);
        return { applied: this.edits !== null };
      }
      return null;
    };
    this.rpc.heard = (method, params) => {
      if (method !== "textDocument/publishDiagnostics") return;
      const { uri, diagnostics } = params as { uri: string; diagnostics: LspDiagnostic[] };
      const path = this.pathOf(uri);
      if (path === null || !this.open.has(path)) return;
      this.found.set(path, { at: Date.now(), list: diagnostics });
      this.tellWaiting();
    };
    this.ready = this.begin(options);
    this.ready.catch(() => {});
  }

  private async begin(options: unknown): Promise<void> {
    const root = pathToFileURL(this.root).href;
    const { capabilities } = await this.rpc.ask<{ capabilities: Capabilities }>("initialize", {
      // With ours it would look whether we still run, which the fence forbids, and end itself.
      processId: null,
      rootUri: root,
      workspaceFolders: [{ uri: root, name: "project" }],
      initializationOptions: options,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        textDocument: {
          synchronization: { didSave: false },
          completion: { completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], deprecatedSupport: true, labelDetailsSupport: true, insertReplaceSupport: true, resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] } }, completionList: { itemDefaults: ["commitCharacters", "editRange", "insertTextFormat", "data"] }, contextSupport: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
          definition: { linkSupport: false },
          rename: {},
          codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ["", "quickfix", "refactor", "source", "source.organizeImports", "source.fixAll"] } }, isPreferredSupport: true, disabledSupport: true, dataSupport: true, resolveSupport: { properties: ["edit"] } },
          publishDiagnostics: { tagSupport: { valueSet: [1, 2] }, codeDescriptionSupport: true },
          diagnostic: { tagSupport: { valueSet: [1, 2] } },
          semanticTokens: { requests: { full: true }, tokenTypes: TOKENS, tokenModifiers: ["declaration", "readonly", "static", "deprecated", "defaultLibrary"], formats: ["relative"] },
        },
        workspace: { applyEdit: true, configuration: true, workspaceFolders: true, workspaceEdit: { documentChanges: true }, didChangeWatchedFiles: { dynamicRegistration: true } },
      },
    }, 40_000);
    this.can = capabilities;
    this.rpc.tell("initialized", {});
  }

  uri = (path: string): string => pathToFileURL(`${this.root}/${path}`).href;
  /** Null = it lies somewhere else. */
  pathOf(uri: string): string | null {
    if (!uri.startsWith("file:")) return null;
    const rel = relative(this.root, fileURLToPath(uri));
    return rel === "" || rel.startsWith("..") ? null : rel;
  }

  text(path: string, language: string, text: string): void {
    const known = this.open.get(path);
    if (known?.text === text) return;
    this.asked.set(path, Date.now());
    if (!known) {
      this.open.set(path, { version: 1, text });
      this.rpc.tell("textDocument/didOpen", { textDocument: { uri: this.uri(path), languageId: language, version: 1, text } });
      return;
    }
    known.version += 1;
    known.text = text;
    this.rpc.tell("textDocument/didChange", { textDocument: { uri: this.uri(path), version: known.version }, contentChanges: [{ text }] });
  }

  close(path: string): void {
    if (!this.open.delete(path)) return;
    this.found.delete(path);
    this.asked.delete(path);
    this.rpc.tell("textDocument/didClose", { textDocument: { uri: this.uri(path) } });
  }

  /** Files changed on the disk: 1 made, 2 changed, 3 gone. */
  changed(files: readonly { path: string; how: 1 | 2 | 3 }[]): void {
    this.rpc.tell("workspace/didChangeWatchedFiles", { changes: files.map((f) => ({ uri: this.uri(f.path), type: f.how })) });
    // What the open files say may be another thing now.
    for (const path of this.open.keys()) this.asked.set(path, Date.now());
  }

  async problems(path: string): Promise<LspDiagnostic[]> {
    if (this.can.diagnosticProvider) {
      const answer = await this.ask<{ items?: LspDiagnostic[] } | null>("textDocument/diagnostic", { textDocument: { uri: this.uri(path) } });
      const list = answer?.items ?? [];
      this.found.set(path, { at: Date.now(), list });
      return list;
    }
    const until = Date.now() + 12_000;
    for (;;) {
      const now = this.found.get(path);
      const settled = now !== undefined && now.at >= (this.asked.get(path) ?? 0) ? now.at + SETTLED_MS - Date.now() : null;
      if (this.ended || !this.open.has(path) || (settled !== null && settled <= 0) || Date.now() >= until) return now?.list ?? [];
      await new Promise<void>((done) => {
        const end = () => {
          clearTimeout(timer);
          this.waiting.delete(end);
          done();
        };
        const timer = setTimeout(end, settled ?? until - Date.now());
        this.waiting.add(end);
      });
    }
  }

  /** As they were said the last time. */
  known = (path: string): LspDiagnostic[] => this.found.get(path)?.list ?? [];
  canDo = (what: keyof Capabilities): boolean => Boolean(this.can[what]);
  legend = () => this.can.semanticTokensProvider?.legend ?? null;

  async ask<T>(method: string, params: unknown, ms?: number): Promise<T> {
    await this.ready;
    return this.rpc.ask<T>(method, params, ms);
  }

  /** What an action would change. Some say it only once they are carried out: then their change comes to us, not to the disk. */
  async changesBy(action: CodeAction): Promise<FileChanges> {
    let full = action;
    if (!action.edit && action.data !== undefined && typeof this.can.codeActionProvider === "object" && this.can.codeActionProvider.resolveProvider) full = await this.ask<CodeAction>("codeAction/resolve", action);
    if (full.edit) return this.filesOf([full.edit]);
    const command = typeof full.command === "string" ? { command: full.command, arguments: full.arguments } : full.command;
    if (!command) return [];
    if (this.edits !== null) throw new Error("another action is being asked for");
    this.edits = [];
    try {
      await this.ask("workspace/executeCommand", command);
      return this.filesOf(this.edits);
    } finally {
      this.edits = null;
    }
  }

  /** Only what lies in the folder: nothing else is ever changed from here. */
  filesOf(edits: readonly WorkspaceEdit[]): FileChanges {
    const by = new Map<string, TextChange[]>();
    const add = (uri: string, list: LspEdit[]) => {
      const path = this.pathOf(uri);
      if (path !== null) by.set(path, [...(by.get(path) ?? []), ...changesOf(list)]);
    };
    for (const e of edits) {
      for (const [uri, list] of Object.entries(e.changes ?? {})) add(uri, list);
      for (const d of e.documentChanges ?? []) if ("textDocument" in d) add(d.textDocument.uri, d.edits);
    }
    return [...by].filter(([, changes]) => changes.length > 0).map(([path, changes]) => ({ path, changes }));
  }

  stop(): void {
    this.child.kill("SIGKILL");
    this.end();
  }

  private end(): void {
    this.ended = true;
    this.tellWaiting();
  }
  private tellWaiting(): void {
    for (const tell of [...this.waiting]) tell();
  }
}
