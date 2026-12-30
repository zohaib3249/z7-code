import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { CREATE, UPDATE } from "../../artifacts/artifacts.ts";
import { artifactsServer, ARTIFACTS_SERVER, type ArtifactMaker, IS_ARTIFACT_TOOL } from "../../artifacts/tool.ts";
import { notesServer, NOTES_SERVER, type NoteTaker } from "../../automations/tool.ts";
import type { Jira } from "../../jira/jira.ts";
import { jiraTools } from "../../jira/tools.ts";
import type { Tickets } from "../../jira/tickets.ts";
import { AppError } from "../../lib/errors.ts";
import { type AskMain, userServer, USER_SERVER } from "../../tools/askUser.ts";
import type { OwnTool } from "../../tools/ownServer.ts";
import { chatTools } from "../../tools/chatTools.ts";
import type { SessionPlugin } from "../../plugins/types.ts";
import { ToolServerError } from "../../tools/servers/client.ts";
import type { ToolServers } from "../../tools/servers/servers.ts";
import { serverOf } from "../../plugins/scripts.ts";
import type { ProviderEvent, SessionOptions, SessionSkills } from "../types.ts";

/** The tool servers of a chat, looked up at the last moment so their secrets are nowhere else. */
export interface Toolbox {
  open(opts: SessionOptions): Promise<{ servers: Record<string, McpServerConfig>; failed: { name: string; why: string }[] }>;
  /** It did not work; shown in Settings. */
  failed(opts: SessionOptions, name: string, why: string): void;
  /** Everything that happens in the chat, before anybody else hears it. */
  heard?(threadId: string, event: ProviderEvent | "exit"): void;
}

export function createToolbox(tools: ToolServers, { jira, tickets }: { jira: Jira; tickets: Tickets }, notes?: NoteTaker, maker?: ArtifactMaker, /** What else the chat itself can do. */ moreFor: (threadId: string, skills: SessionSkills | undefined) => readonly OwnTool[] = () => [], /** The chat on Auto picked how it goes on. */ took?: (threadId: string, way: string, send?: string) => Promise<string>, /** A helper asks the main agent. */ askMain?: (threadId: string) => AskMain, /** Programs of plugins, as tools. */ scripts?: { of(opts: SessionOptions, plugin: SessionPlugin): McpServerConfig; stop(threadId: string): void }): Toolbox {
  return {
    async open(opts) {
      const { skills, threadId } = opts;
      const ask = (skills?.agent?.helpers.length ?? 0) > 0 || skills?.started === true;
      const more = [...(skills?.started ? [] : chatTools(skills?.mode ?? null, skills?.alone, took && ((way, send) => took(threadId, way, send)), skills?.noRepo === true && !skills.opens)), ...moreFor(threadId, skills)];
      const servers: Record<string, McpServerConfig> = {
        ...(skills?.jira ? { jira: jiraTools(jira, (key) => tickets.look(threadId, key)) } : {}),
        ...(notes && skills?.notes ? { [NOTES_SERVER]: notesServer(notes, threadId) } : {}),
        ...(maker ? { [ARTIFACTS_SERVER]: artifactsServer(maker, threadId) } : {}),
        [USER_SERVER]: userServer({ ask, more, askMain: skills?.started ? undefined : askMain?.(threadId) }),
      };
      for (const p of scripts ? (skills?.plugins ?? []) : []) if (p.scripts.length > 0) servers[serverOf(p.id)] = scripts!.of(opts, p);
      const failed: { name: string; why: string }[] = [];
      for (const { id, name } of skills?.tools ?? []) {
        try {
          const to = await tools.connection(id);
          // Claude looks a tool up when it needs one; the full list would fill its view.
          servers[name] = { ...to, alwaysLoad: false };
        } catch (err) {
          failed.push({ name, why: err instanceof ToolServerError || err instanceof AppError ? err.message : "It is not set up completely." });
        }
      }
      return { servers, failed };
    },
    heard(threadId, event) {
      if (event === "exit" || (event.type === "turn.done" && event.status === "interrupted")) scripts?.stop(threadId);
      if (!maker) return;
      const { artifacts } = maker;
      if (event === "exit" || event.type === "turn.done") artifacts.answerEnded(threadId);
      else if (event.type === "tool.started" && IS_ARTIFACT_TOOL.test(event.name)) artifacts.written(event.toolUseId);
      else if (event.type === "tool.writing") {
        const tool = event.name.replace(IS_ARTIFACT_TOOL, "");
        if (event.json === null) artifacts.written(event.toolUseId);
        else if (tool === CREATE || tool === UPDATE) artifacts.write(threadId, event.toolUseId, tool, event.json);
      }
    },
    failed({ skills }, name, why) {
      const tool = skills?.tools.find((t) => t.name === name);
      if (tool) tools.failed(tool.id, `It did not work in a chat. ${why}`);
    },
  };
}
