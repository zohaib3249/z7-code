import { existsSync } from "node:fs";
import type { Provider, ProviderSession, SessionOptions, ToolCheck, HelperBack, HelperOf, Reminder, Ending } from "../types.ts";
import { claudeAs } from "../../accounts/homes.ts";
import { MAIN_ACCOUNT } from "../../../../shared/accounts.ts";
import { claudeEnv, MANAGED_MCP_FILE } from "./env.ts";
import { keptIn, type PluginHookRun, sessionKey } from "./options.ts";
import { hideScript } from "../../tools/hideScript.ts";
import { ProviderStartError } from "../errors.ts";
import { isPointNotFound } from "./errors.ts";
import { findResumePoint, mayGoOn } from "./resume.ts";
import { ClaudeSession, type ClaudeSessionDeps, ToolsStuck } from "./session.ts";
import type { Toolbox } from "./toolbox.ts";

export interface ClaudeProviderOptions {
  env?: NodeJS.ProcessEnv;
  executable?: string;
  /** Before every tool call. Left out = only the built-in guardrails. */
  check?: ToolCheck;
  /** See `ClaudeSessionDeps`. */
  open?: () => readonly string[];
  /** All folders a chat works in, and the main ones of their repos: passwords in there are kept from it. */
  foldersOf?: (threadId: string) => readonly string[];
  /** Where the app keeps its own. Needed to keep passwords out of what commands write. */
  dataDir?: string;
  /** See `QueryDeps`. */
  sent?: (opts: SessionOptions, prompt: string) => boolean;
  helperBack?: HelperBack;
  helperOf?: HelperOf;
  reminder?: Reminder;
  ending?: Ending;
  pluginHook?: PluginHookRun;
  usage?: (info: Parameters<NonNullable<ClaudeSessionDeps["usage"]>>[0], account: string) => void;
  /** Which account a chat uses. Left out = the one of this computer. */
  accounts?: { of(threadId: string): string; vars(id: string): Record<string, string>; ready(id: string): Promise<void>; began(threadId: string, id: string): void };
  reached?: ClaudeSessionDeps["reached"];
  /** The user's own tool servers. Left out = none. */
  tools?: Toolbox;
  toolsTimeoutMs?: number;
  /** Helpers one main agent may start at the same time. The callback is read for each new chat, so Settings changes reach new chats at once. Left out = the built-in default. */
  helpersAtOnce?: () => number;
}

export class ClaudeProvider implements Provider {
  readonly id = "claude";
  private readonly options: ClaudeProviderOptions;

  constructor(options: ClaudeProviderOptions = {}) {
    this.options = options;
  }

  sessionKey(opts: SessionOptions): string {
    const account = this.accountOf(opts);
    // With another account it is another process, that goes on with the same conversation.
    return account === MAIN_ACCOUNT ? sessionKey(opts) : `${sessionKey(opts)} ${account}`;
  }

  private accountOf({ threadId }: SessionOptions): string {
    return this.options.accounts?.of(threadId) ?? MAIN_ACCOUNT;
  }

  async openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession> {
    const { foldersOf, dataDir, env = process.env, executable, check, open: mayGet, pluginHook, usage, reached, tools: all, toolsTimeoutMs } = this.options;
    // These are about the chat itself, not about an agent it started.
    const { sent, helperBack, helperOf, reminder, ending } = opts.as === undefined ? this.options : {};
    // What the chat's tools still do must not end with an agent.
    const tools = all && opts.as !== undefined ? { open: all.open, failed: all.failed } : all;
    const resumeAt = opts.resumeAt !== undefined ? opts.resumeAt : opts.resume || opts.copyOf ? await findResumePoint(opts.copyOf ?? opts.nativeSessionId, env) : undefined;
    if (opts.resume) await mayGoOn(opts.nativeSessionId, env);
    const account = this.accountOf(opts);
    const key = this.sessionKey(opts);
    this.options.accounts?.began(opts.threadId, account);
    await this.options.accounts?.ready(account);
    const hides = opts.skills?.free === undefined && dataDir !== undefined ? { CLAUDE_CODE_SHELL_PREFIX: hideScript(dataDir), Z7_HIDE_IN: JSON.stringify(keptIn(opts, foldersOf)) } : {};
    const openAt = (toolbox: Toolbox | undefined, resumeAt: string | undefined) =>
      ClaudeSession.open(opts, {
        key,
        env: { ...claudeAs(claudeEnv(env, opts.threadId, this.options.helpersAtOnce?.()), this.options.accounts?.vars(account)), ...hides },
        ...(foldersOf === undefined ? {} : { foldersOf }),
        managedMcp: existsSync(MANAGED_MCP_FILE),
        ...(check === undefined ? {} : { check }),
        ...(mayGet === undefined ? {} : { open: mayGet() }),
        ...(sent === undefined ? {} : { sent: (prompt) => sent(opts, prompt) }),
        ...(helperBack === undefined ? {} : { helperBack }),
        ...(helperOf === undefined ? {} : { helperOf }),
        ...(reminder === undefined ? {} : { reminder }),
        ...(ending === undefined ? {} : { ending }),
        ...(pluginHook === undefined ? {} : { pluginHook }),
        ...(usage === undefined ? {} : { usage: (info) => usage(info, account) }),
        ...(reached === undefined ? {} : { reached }),
        ...(toolbox === undefined ? {} : { tools: toolbox }),
        ...(toolsTimeoutMs === undefined ? {} : { toolsTimeoutMs }),
        ...(resumeAt === undefined ? {} : { resumeAt }),
        ...(signal === undefined ? {} : { signal }),
        ...(executable === undefined ? {} : { executable }),
      });
    const open = async (toolbox: Toolbox | undefined) => {
      try {
        return await openAt(toolbox, resumeAt);
      } catch (err) {
        // At its end is better than not at all. A place somebody asked for leaves something out on purpose, so that one stays.
        if (resumeAt === undefined || opts.resumeAt !== undefined || !(err instanceof ProviderStartError) || !isPointNotFound(String(err.cause))) throw err;
        console.error(`claude has no message ${resumeAt} in chat ${opts.threadId}; it goes on at the end`);
        return openAt(toolbox, undefined);
      }
    };
    try {
      return await open(tools);
    } catch (err) {
      if (!(err instanceof ToolsStuck) || !tools) throw err;
      // Once more without them: a chat that can't use a tool is better than none.
      console.error(`claude hung on the tool servers of chat ${opts.threadId}; starting it without them`);
      return open({ open: async () => ({ servers: {}, failed: (opts.skills?.tools ?? []).map((t) => ({ name: t.name, why: "It took too long to answer." })) }), failed: tools.failed, ...(tools.heard === undefined ? {} : { heard: tools.heard }) });
    }
  }
}
