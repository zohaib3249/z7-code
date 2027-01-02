import { checkSshKey, findGh, GH_PAGE, ghInstall, installGh, makeSshKey, sshKey } from "../github/setupTools.ts";
import { registerApiModelMethods } from "../providers/api/methods.ts";
import { Outside } from "./outside.ts";
import { isProvider } from "../providers/install.ts";
import { addedTo } from "../chats/attachments.ts";
import { shortStep } from "../chats/short.ts";
import { threadUsage } from "../chats/usage.ts";
import { type AutoStop, STOPS } from "../../../shared/auto.ts";
import type { ChatFrom, ChatStart, LineComment, PreviewView, RepoName, TextQuery } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import { isSomething } from "../git/branches.ts";
import { checkRepo } from "../git/clones.ts";
import { readNotHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { loopOf, loopProblem } from "../../../shared/commands.ts";
import type { Laters } from "../later/laters.ts";
import { AppError } from "../lib/errors.ts";
import { Together } from "../lib/together.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { Team } from "../team.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { modeNow } from "../../../shared/modes.ts";
import { PROVIDER_IDS, type ProviderId } from "../../../shared/providers.ts";
import type { Work } from "./work.ts";

const RELOAD_MESSAGE = "The page sent something the server could not read. Reload the page and try again.";
const MAX_TITLE = 200;

function fields(params: unknown): Record<string, unknown> {
  return (params ?? {}) as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value === "" || value.length > 4096 || value.includes("\0")) throw new AppError("bad_request", RELOAD_MESSAGE);
  return value;
}

/** Null = the id of a repo in the list. */
function away(projectId: string): RepoName | null {
  const repo = readNotHere(projectId);
  if (repo) checkRepo(repo);
  return repo;
}

const MAX_MESSAGE = 400_000;

export function chatStart(params: unknown): ChatStart {
  const { commandId, mode: asked, agent, from, text: message, attachments, ticket, stop, model, effort, account } = fields(params);
  const mode = modeNow(asked);
  if (mode === null || typeof message !== "string" || !Array.isArray(attachments)) throw new AppError("bad_request", RELOAD_MESSAGE);
  if (message.length > MAX_MESSAGE) throw new AppError("bad_request", "This message is too long. Put the long part in a file and add it.");
  const id = text(commandId);
  if (id.length > 200) throw new AppError("bad_request", RELOAD_MESSAGE);
  return { commandId: id, mode, agent: agent === null ? null : text(agent), from: chatFrom(from), text: message, attachments: attachments.map(text), ticket: typeof ticket === "string" && ticket !== "" ? ticket : null, ...(STOPS.includes(stop as AutoStop) ? { stop: stop as AutoStop } : {}), ...(model == null ? {} : { model: text(model), effort: effort == null ? null : text(effort) }), ...(account == null ? {} : { account: text(account) }) };
}

function chatFrom(given: unknown): ChatFrom {
  const from = fields(given);
  if (from.here === true) return { here: true };
  if ("branch" in from) return { branch: text(from.branch) };
  return { new: from.new === null ? null : text(from.new), base: from.base === undefined || from.base === null ? null : text(from.base) };
}

function textQuery(given: unknown): TextQuery {
  const { words, matchCase, wholeWord, isPattern, only, not } = fields(given);
  if (typeof words !== "string" || typeof only !== "string" || typeof not !== "string") throw new AppError("bad_request", RELOAD_MESSAGE);
  if (words.length > 10_000 || only.length > 2000 || not.length > 2000) throw new AppError("bad_request", "This is too long to search for. Use fewer words.");
  return { words, matchCase: matchCase === true, wholeWord: wholeWord === true, isPattern: isPattern === true, only, not };
}

function commentOf(given: unknown): LineComment {
  const { id, path, side, line, code, text: words } = fields(given);
  if ((side !== "old" && side !== "now") || !Number.isInteger(line) || (line as number) < 1 || typeof code !== "string" || typeof words !== "string") throw new AppError("bad_request", RELOAD_MESSAGE);
  return { id: text(id), path: text(path), side, line: line as number, code, text: words };
}

export function registerWorkMethods(registry: MethodRegistry, work: Work, { store, runs, laters, team: { changes, guard, touches, tickets } }: { store: ChatStore; runs: RunManager; laters?: Pick<Laters, "loop"> | undefined; team: Pick<Team, "changes" | "guard" | "touches" | "tickets"> }): void {
  registry.register("repos.list", () => work.repos.list());
  registry.register("repos.refresh", async () => {
    await work.github.refresh();
    return work.repos.list();
  });
  registry.register("project.remove", async (params) => {
    const projectId = text(fields(params).projectId);
    work.repos.remove(projectId);
    await work.clones.tidy(projectId);
    return {};
  });
  registry.register("project.moved", async (params) => {
    const { projectId, path } = fields(params);
    await work.repos.moved(text(projectId), text(path));
    await work.branches.repair(text(projectId));
    return {};
  });
  registry.register("project.setupFolders", (params) => work.setupFrom.look(text(fields(params).projectId)));
  registry.register("project.setupFrom", async (params) => {
    const { projectId, path } = fields(params);
    await work.setupFrom.set(text(projectId), path === null ? null : text(path));
    return {};
  });
  registry.register("setup.get", () => work.setup.view());
  registry.register("signIn.start", (params) => {
    const host = text(fields(params).host);
    if (!/^[a-z0-9][a-z0-9.-]{0,200}$/i.test(host)) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.github.signIn.start(host);
  });
  registry.register("signIn.cancel", () => work.github.signIn.cancel());
  registry.register("signIn.ghHow", () => ({ missing: findGh() === null, shown: ghInstall()?.shown ?? null, page: GH_PAGE }));
  // Installed, then the sign-in starts by itself: GitHub's page opens with the code.
  registry.register("signIn.ghInstall", async () => {
    const plan = ghInstall();
    if (!plan) throw new AppError("conflict", `Install GitHub's program from ${GH_PAGE}, then press Check again.`);
    const problem = await installGh(plan);
    if (problem) throw new AppError("conflict", problem);
    await work.github.refresh();
    if (findGh() !== null) await work.github.signIn.start("github.com");
    return {};
  }, { pageOnly: true });
  registry.register("sshKey.get", () => sshKey());
  registry.register("sshKey.make", async () => {
    try {
      return await makeSshKey();
    } catch (err) {
      throw new AppError("conflict", err instanceof Error ? err.message : "The key could not be made. Try again.");
    }
  }, { pageOnly: true });
  registry.register("sshKey.check", () => checkSshKey());
  registry.register("setup.rulesRepo", async (params) => {
    const { repo } = fields(params);
    await work.setup.useRules(repo === null || repo === "" ? null : text(repo));
    return {};
  });
  registry.register("skillsRepo.look", (params) => {
    const { path } = fields(params);
    return work.setup.lookAtRules(path === null || path === undefined ? null : text(path));
  });
  registry.register("clone.get", (params) => ({ clone: work.clones.view(text(fields(params).projectId)) }));
  registry.register("thread.takeBack", (params) => work.chats.takeBack(text(fields(params).threadId)));
  registry.register("thread.tryAgain", async (params) => {
    const threadId = text(fields(params).threadId);
    const projectId = store.getThread(threadId)?.projectId;
    // What was wrong with the clone was wrong for every chat that waits for it.
    const all = projectId !== undefined && work.clones.coming(projectId) ? store.listThreads({ projectId }).map((t) => t.id) : [threadId];
    await Promise.all(all.map((id) => (store.agentOf(id) === id ? runs.tryAgain(id) : work.chats.folderReady(id))));
    return {};
  });
  registry.register("thread.rename", (params) => {
    const { threadId, title } = fields(params);
    if (typeof title !== "string") throw new AppError("bad_request", RELOAD_MESSAGE);
    if (title.trim().length > MAX_TITLE) throw new AppError("bad_request", `This name is too long. Use at most ${MAX_TITLE} letters.`);
    store.renameThread(text(threadId), title.replace(/\s+/g, " "));
    return {};
  });
  registry.register("thread.archive", async (params) => {
    const { threadId, archived } = fields(params);
    if (typeof archived !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    if (archived) await Promise.all([work.terminals.closeOf(text(threadId)), work.previews.closeOf(store.getThread(text(threadId)))]);
    await runs.archive(text(threadId), archived);
    return {};
  });
  registry.register("thread.settle", (params) => {
    const { threadId, settled } = fields(params);
    if (typeof settled !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    store.setThreadSettled(text(threadId), settled);
    return {};
  });
  /** Off the list of its chat. Its files stay; one from before keeps its talk too. */
  const off = async (threadId: string) => {
    const chat = store.getThread(threadId);
    await Promise.all([work.terminals.closeOf(threadId), work.previews.closeOf(chat)]);
    if (store.agentOf(threadId) === threadId) return runs.archive(threadId, true);
    work.comments.removeOf(threadId);
    await work.chats.takeOff(threadId);
  };
  const remove = async (threadId: string) => {
    const chat = store.getThread(threadId);
    for (const id of store.partsOf(threadId)) if (store.agentOf(id) !== id) await off(id);
    const { worktreePath: path = null, projectId } = chat ?? {};
    await runs.remove(threadId);
    await Promise.all([work.terminals.closeOf(threadId), work.previews.closeOf(chat)]);
    work.attachments.removeOf(threadId);
    await tickets.removeOf(threadId);
    work.comments.removeOf(threadId);
    // One that got its repo later has one too.
    work.chats.removePlainFolder(threadId);
    if (projectId === WITHOUT_REPO) return { kept: null };
    await work.snapshots.forget(threadId, path);
    // Looked at only now: until it was stopped, Claude could still write.
    const left = await work.branches.leftover(path, threadId);
    if (path !== null) await work.branches.release(path, left);
    if (projectId !== undefined) await work.clones.tidy(projectId);
    return { kept: left !== null && isSomething(left) ? left : null };
  };
  registry.register("thread.delete", (params) => remove(text(fields(params).threadId)));
  registry.register("chat.connect", (params) => {
    const { threadId, projectId, from, folder } = fields(params);
    if (folder !== undefined) return work.folders.take(text(threadId), text(folder));
    return work.chats.connect(text(threadId), away(text(projectId)) ?? text(projectId), chatFrom(from));
  });
  registry.register("chat.disconnect", async (params) => {
    await work.chats.disconnect(text(fields(params).threadId), {
      changed: async (id) => {
        const list = await work.snapshots.list(id);
        return list.state === "ready" ? list.files.length : 0;
      },
      off,
    });
    return {};
  });
  registry.register("thread.leftover", (params) => {
    const threadId = text(fields(params).threadId);
    return work.branches.leftover(store.getThread(threadId)?.worktreePath ?? null, threadId);
  });
  registry.register("branches.list", async (params) => {
    const { projectId, search } = fields(params);
    if (typeof search !== "string" || search.length > 200) throw new AppError("bad_request", RELOAD_MESSAGE);
    const id = text(projectId);
    const repo = away(id);
    return repo ? work.branches.listAway(repo, await work.repos.find(repo), search) : work.branches.list(id, search);
  });
  registry.register("branches.refresh", async (params) => {
    const id = text(fields(params).projectId);
    const repo = away(id);
    await (repo ? work.branches.refreshAway(repo) : work.branches.refresh(id));
    changes.tell("branches");
    return {};
  });
  registry.register("thread.set", (params) => {
    const { threadId, mode: asked, agent } = fields(params);
    const mode = modeNow(asked);
    if (mode === null) throw new AppError("bad_request", RELOAD_MESSAGE);
    work.chats.set(text(threadId), mode, agent === null ? null : text(agent));
    return {};
  });
  registry.register("thread.model", async (params) => {
    const { threadId, model, effort } = fields(params);
    await work.chats.setModel(text(threadId), text(model), effort === null ? null : text(effort));
    return {};
  });
  registry.register("providers.list", async (params) => ({ providers: await work.agentPrograms.list(fields(params).again === true) }));
  registry.register("providers.turn", (params) => {
    const { id, on } = fields(params);
    if (!PROVIDER_IDS.includes(id as ProviderId) || typeof on !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    work.agentPrograms.turn(id as ProviderId, on);
    return {};
  });
  registry.register("providers.setUp", (params) => {
    const { id, what, account, cols, rows } = fields(params);
    if (!isProvider(id) || (what !== "install" && what !== "sign-in")) throw new AppError("bad_request", RELOAD_MESSAGE);
    if (account !== undefined) return work.agentPrograms.signInTo(id, text(account), Number(cols), Number(rows));
    return work.agentPrograms.setUp(id, what, Number(cols), Number(rows));
  }, { pageOnly: true });
  registry.register("providers.show", (params) => {
    const { models, on } = fields(params);
    if (!Array.isArray(models) || typeof on !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    work.agentPrograms.show(models.map(text), on);
    return {};
  });
  registry.register("providers.ownModel", async (params) => {
    const { id, model, on } = fields(params);
    if (!isProvider(id) || typeof model !== "string" || typeof on !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    await work.agentPrograms.ownModel(id, model, on);
    return {};
  });
  if (work.apiModels) registerApiModelMethods(registry, work.apiModels);
  registry.onlyPage("providers.turn", "providers.setUp", "providers.show", "providers.ownModel");
  registry.register("agreed.get", (params) => work.agreed.get(text(fields(params).threadId)));
  registry.register("agreed.change", async (params) => {
    const { threadId, commandId, itemId, questionId, answer } = fields(params);
    await work.agreed.change(text(threadId), text(commandId), { itemId: text(itemId), questionId: questionId === null ? null : text(questionId), answer: text(answer) });
    return {};
  });
  registry.register("agreed.plan", async (params) => {
    await work.agreed.plan(text(fields(params).threadId));
    return {};
  });
  registry.register("plans.get", (params) => work.plans.get(text(fields(params).threadId)));
  registry.register("plans.save", (params) => {
    const { threadId, commandId, itemId, plan, over } = fields(params);
    return work.plans.save(text(threadId), text(commandId), text(itemId), plan, over === true);
  });
  registry.register("plans.start", async (params) => {
    await work.plans.start(text(fields(params).threadId), text(fields(params).itemId));
    return {};
  });
  registry.register("plans.refuse", (params) => {
    work.plans.refuse(text(fields(params).threadId), text(fields(params).itemId));
    return {};
  });
  registry.register("plans.check", async (params) => {
    await work.plans.check(text(fields(params).threadId), text(fields(params).itemId));
    return {};
  });
  registry.register("thread.step", (params) => {
    const { threadId, itemId } = fields(params);
    const item = store.getItem(text(itemId));
    if (item === null || item.threadId !== text(threadId)) throw new AppError("not_found", "This step is no longer there.");
    return { item };
  });
  registry.register("thread.history", async (params) => {
    const { threadId, cursor } = fields(params);
    const read = () => {
      const page = store.restBefore(text(threadId), text(cursor));
      return { ...page, items: page.items.map(shortStep) };
    };
    const page = read();
    if (page.items.length > 0 || !work.sessions.hasOlder(text(threadId))) return page;
    await work.sessions.loadOlder(text(threadId));
    return read();
  });
  registry.register("sessions.list", (params) => {
    const { projectId, here } = fields(params);
    const id = projectId === null ? null : text(projectId);
    return work.sessions.all(id === null ? null : (away(id) ?? id), here === true);
  }, { pageOnly: true });
  /** One that is only on GitHub is not in the list, so there it is as if none was named. */
  const sessionsRepo = (id: unknown) => (id === null || away(text(id)) ? null : text(id));
  registry.register("sessions.open", (params) => {
    const { projectId, sessionId, place } = fields(params);
    if (place !== null && place !== "copy" && place !== "own") throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.sessions.open(sessionsRepo(projectId), text(sessionId), place);
  }, { pageOnly: true });
  registry.register("sessions.bring", (params) => {
    const { projectId, sessionIds } = fields(params);
    if (!Array.isArray(sessionIds) || sessionIds.length === 0 || sessionIds.length > 20_000) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.sessions.bring(sessionsRepo(projectId), sessionIds.map(text));
  }, { pageOnly: true });
  registry.register("sessions.bringing", () => ({ bringing: work.sessions.bringing() }), { pageOnly: true });
  registry.register("sessions.stop", () => {
    work.sessions.stop();
    return {};
  }, { pageOnly: true });
  registry.register("sessions.look", (params) => work.sessions.look(text(fields(params).threadId)), { pageOnly: true });
  registry.register("thread.fork", (params) => {
    const { threadId, runId } = fields(params);
    return work.sessions.fork(text(threadId), runId === null ? null : text(runId));
  }, { pageOnly: true });
  registry.register("sessions.copy", async (params) => {
    await work.sessions.copy(text(fields(params).threadId));
    return {};
  }, { pageOnly: true });
  registry.register("thread.money", (params) => {
    const threadId = text(fields(params).threadId);
    return { used: guard.limits.used(threadId).dollars };
  });
  registry.register("thread.usage", (params) => threadUsage(store, text(fields(params).threadId)));
  registry.register("thread.added", (params) => ({ files: addedTo(store, text(fields(params).threadId)) }));
  /** Whoever looks at a folder is told when it changes. */
  const looked = (threadId: string) => {
    const path = store.getThread(threadId)?.worktreePath;
    if (path) work.watch.look(path);
    return threadId;
  };
  registry.register("changes.get", (params) => {
    const threadId = looked(text(fields(params).threadId));
    if (!runs.isAnswering(threadId)) void work.branches.opened(threadId);
    return work.snapshots.list(threadId);
  });
  registry.register("changes.file", (params) => {
    const { threadId, version, path, from, whole } = fields(params);
    return work.snapshots.file(text(threadId), text(version), text(path), from === null ? null : text(from), whole === true);
  });
  registry.register("changes.touches", async (params) => {
    const threadId = text(fields(params).threadId);
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    return { touches: touches(thread.projectId, await work.snapshots.patches(threadId, text(fields(params).version))) };
  });
  registry.register("changes.undo", (params) => {
    const { threadId, runId, back, overlap } = fields(params);
    if (typeof back !== "boolean" || (overlap !== "ask" && overlap !== "keep" && overlap !== "undo")) throw new AppError("bad_request", RELOAD_MESSAGE);
    const id = text(threadId);
    const undo = () => work.snapshots.undo(id, text(runId), { back, overlap });
    const folder = store.getThread(id)?.worktreePath;
    return folder ? runs.alone(folder, undo) : undo();
  });
  registry.register("comments.list", (params) => ({ comments: work.comments.list(text(fields(params).threadId)), beside: work.comments.beside(text(fields(params).threadId)) }));
  registry.register("comments.save", (params) => {
    const threadId = text(fields(params).threadId);
    if (!store.getThread(threadId)) throw threadNotFound();
    work.comments.save(threadId, commentOf(fields(params).comment));
    return {};
  });
  registry.register("comments.remove", (params) => {
    const { threadId, id } = fields(params);
    work.comments.remove(text(threadId), text(id));
    return {};
  });
  registry.register("files.list", (params) => {
    const { threadId, path, ignored, all } = fields(params);
    if (typeof path !== "string" || path.length > 4096) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.files.list(looked(text(threadId)), path, ignored === true, all === true ? Number.POSITIVE_INFINITY : undefined);
  });
  const { editing } = work;
  const ours = { pageOnly: true };
  /** The user works in this chat's folder, so it is not put away soon. */
  const used = (threadId: string) => {
    work.copies.used(threadId);
    return threadId;
  };
  registry.register("code.open", (params) => {
    const { threadId, path, secret } = fields(params);
    return editing.open(looked(text(threadId)), text(path), secret === true);
  }, ours);
  registry.register("code.save", (params) => {
    const { threadId, path, text: words, base, ends } = fields(params);
    if (typeof words !== "string" || (base !== null && typeof base !== "string") || (ends !== undefined && ends !== "lf" && ends !== "crlf")) throw new AppError("bad_request", RELOAD_MESSAGE);
    return editing.save(used(text(threadId)), text(path), words, base, ends);
  }, ours);
  registry.register("code.versions", (params) => {
    const { threadId, paths } = fields(params);
    if (!Array.isArray(paths) || paths.length > 200) throw new AppError("bad_request", RELOAD_MESSAGE);
    return { versions: editing.versions(looked(text(threadId)), paths.map(text)) };
  }, ours);
  const outside = new Outside((threadId) => work.files.at(threadId));
  registry.register("outside.where", (params) => outside.where(text(fields(params).threadId)), ours);
  registry.register("outside.apps", (params) => {
    const { threadId, path } = fields(params);
    if (typeof path !== "string" || path.length > 4096) throw new AppError("bad_request", RELOAD_MESSAGE);
    return outside.apps(text(threadId), path);
  }, ours);
  registry.register("outside.open", async (params) => {
    const { threadId, paths, how } = fields(params);
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 500 || !paths.every((p) => typeof p === "string" && p.length <= 4096)) throw new AppError("bad_request", RELOAD_MESSAGE);
    await outside.open(text(threadId), paths as string[], how === "show" ? how : { app: text(fields(how).app) });
    return {};
  }, ours);
  registry.register("code.create", (params) => {
    const { threadId, path, kind } = fields(params);
    if (kind !== "file" && kind !== "folder") throw new AppError("bad_request", RELOAD_MESSAGE);
    editing.create(used(text(threadId)), text(path), kind);
    return {};
  }, ours);
  registry.register("code.move", (params) => {
    const { threadId, from, to } = fields(params);
    editing.move(used(text(threadId)), text(from), text(to));
    return {};
  }, ours);
  registry.register("code.duplicate", (params) => editing.duplicate(used(text(fields(params).threadId)), text(fields(params).path)), ours);
  registry.register("code.copy", (params) => {
    const { threadId, from, path, into } = fields(params);
    if (typeof into !== "string" || into.length > 4096) throw new AppError("bad_request", RELOAD_MESSAGE);
    return editing.copy({ threadId: looked(text(from)), path: text(path) }, used(text(threadId)), into);
  }, ours);
  registry.register("code.room", (params) => {
    const { threadId, into, names } = fields(params);
    if (typeof into !== "string" || into.length > 4096 || !Array.isArray(names) || names.length > 5000) throw new AppError("bad_request", RELOAD_MESSAGE);
    return { names: editing.room(used(text(threadId)), into, names.map(text)) };
  }, ours);
  registry.register("code.unpack", (params) => editing.unpack(used(text(fields(params).threadId)), text(fields(params).path), fields(params).own === true), ours);
  registry.register("code.trash", async (params) => {
    const { threadId, paths } = fields(params);
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) throw new AppError("bad_request", RELOAD_MESSAGE);
    await editing.trash(used(text(threadId)), ...paths.map(text));
    return {};
  }, ours);
  const { commits, reviews } = work;
  const pathsOf = (params: unknown): string[] => {
    const { paths } = fields(params);
    if (!Array.isArray(paths) || paths.length > 100_000) throw new AppError("bad_request", RELOAD_MESSAGE);
    return paths.map(text);
  };
  registry.register("code.state", (params) => commits.state(looked(text(fields(params).threadId))), ours);
  registry.register("code.stage", async (params) => {
    await commits.stage(used(text(fields(params).threadId)), pathsOf(params), fields(params).on === true);
    return {};
  }, ours);
  registry.register("code.discard", async (params) => {
    await commits.discard(used(text(fields(params).threadId)), pathsOf(params));
    return {};
  }, ours);
  registry.register("code.commit", (params) => {
    const { threadId, message, all, head, repo, seen } = fields(params);
    if (typeof message !== "string" || message.length > 50_000) throw new AppError("bad_request", "This text is too long for a commit. Make it shorter.");
    return commits.commit(used(text(threadId)), message, { all: all === true, head: head === null ? null : text(head), repo: repo ? text(repo) : "", ...(seen === undefined ? {} : { same: (at) => reviews.isSame(at, text(seen)) }) });
  }, ours);
  const changeOf = (given: unknown) => {
    const { path, from } = fields(given);
    return { path: text(path), from: from === null ? null : text(from) };
  };
  registry.register("code.review", (params) => reviews.get(looked(text(fields(params).threadId))), ours);
  registry.register("code.reviewFile", (params) => {
    const { path, from } = changeOf(params);
    return reviews.file(looked(text(fields(params).threadId)), fields(params).accepted === true, path, from, fields(params).whole === true);
  }, ours);
  registry.register("code.decide", (params) => {
    const { threadId, what, files, lines } = fields(params);
    if ((what !== "accept" && what !== "takeBack" && what !== "reject") || !Array.isArray(files) || files.length > 10_000 || (lines !== null && !(Array.isArray(lines) && lines.every(Number.isInteger)))) throw new AppError("bad_request", RELOAD_MESSAGE);
    return reviews.decide(used(text(threadId)), what, files.map((f) => ({ ...changeOf(f), version: text(fields(f).version) })), lines as number[] | null);
  }, ours);
  registry.register("code.rejectBack", (params) => reviews.rejectBack(used(text(fields(params).threadId)), text(fields(params).id)), ours);
  registry.register("code.message", async (params) => {
    const { threadId, repo } = fields(params);
    return { text: await reviews.message(text(threadId), repo ? text(repo) : "") };
  }, ours);
  registry.register("code.who", async (params) => {
    const { threadId, name, email, repo } = fields(params);
    if (typeof name !== "string" || typeof email !== "string" || name.length > 200 || email.length > 200) throw new AppError("bad_request", RELOAD_MESSAGE);
    await commits.setWho(text(threadId), name, email, repo ? text(repo) : "");
    return {};
  }, ours);
  registry.register("code.log", (params) => {
    const { threadId, path, skip, repo } = fields(params);
    if (!Number.isInteger(skip) || (skip as number) < 0) throw new AppError("bad_request", RELOAD_MESSAGE);
    return commits.log(text(threadId), path === null ? null : text(path), skip as number, repo ? text(repo) : "");
  }, ours);
  registry.register("code.commitFiles", (params) => commits.filesIn(text(fields(params).threadId), text(fields(params).sha), fields(params).repo ? text(fields(params).repo) : ""), ours);
  registry.register("code.textAt", (params) => commits.textAt(text(fields(params).threadId), text(fields(params).path), text(fields(params).at)), ours);
  // Each looks through the folders of the repo, and is asked with every change of a file.
  const [hasPage, previewOf] = [new Together<boolean>(), new Together<PreviewView>()];
  registry.register("preview.has", async (params) => {
    const threadId = text(fields(params).threadId);
    return { page: await hasPage.run(threadId, () => work.previews.has(threadId)) };
  });
  registry.register("preview.get", (params) => {
    const threadId = text(fields(params).threadId);
    return previewOf.run(threadId, () => work.previews.get(threadId));
  });
  // What is started here is a program of the repo.
  registry.register("preview.command", async (params) => {
    const { threadId, command } = fields(params);
    const c = fields(command);
    if (typeof c.command !== "string" || typeof c.folder !== "string" || (c.port !== null && typeof c.port !== "number") || typeof c.withFiles !== "boolean" || (c.entry !== undefined && typeof c.entry !== "string")) throw new AppError("bad_request", RELOAD_MESSAGE);
    await work.previews.say(text(threadId), { command: c.command, folder: c.folder, port: c.port, withFiles: c.withFiles, ...(c.entry === undefined ? {} : { entry: c.entry }) });
    return {};
  }, ours);
  registry.register("preview.start", async (params) => {
    const { threadId, side, install } = fields(params);
    if (side !== "now" && side !== "before") throw new AppError("bad_request", RELOAD_MESSAGE);
    await work.previews.start(used(text(threadId)), side, install === true);
    return {};
  }, ours);
  registry.register("preview.step", async (params) => {
    await work.previews.step(used(text(fields(params).threadId)));
    return {};
  }, ours);
  registry.register("preview.add", async (params) => {
    await work.previews.add(used(text(fields(params).threadId)), text(fields(params).offer));
    return {};
  }, ours);
  registry.register("preview.part", async (params) => {
    const { threadId, part, what, install } = fields(params);
    if (what !== "stop" && what !== "start") throw new AppError("bad_request", RELOAD_MESSAGE);
    await work.previews.part(used(text(threadId)), text(part), what, install === true);
    return {};
  }, ours);
  registry.register("preview.python", (params) => {
    const { threadId, folder, choice } = fields(params);
    if (typeof folder !== "string" || (choice !== null && typeof choice !== "string")) throw new AppError("bad_request", RELOAD_MESSAGE);
    work.previews.sayPython(text(threadId), folder, choice);
    return {};
  }, ours);
  registry.register("preview.stop", async (params) => {
    await work.previews.stop(text(fields(params).threadId));
    return {};
  }, ours);
  registry.register("preview.seen", (params) => {
    work.previews.seen(text(fields(params).threadId));
    return {};
  });
  registry.register("terminal.list", (params) => ({ terminals: work.terminals.list(text(fields(params).threadId)) }), ours);
  registry.register("terminal.open", (params) => {
    const { threadId, cols, rows, preview, play } = fields(params);
    if (play !== undefined) return work.terminals.open(text(threadId), Number(cols), Number(rows), work.play(text(threadId), text(fields(play).path), text(fields(play).id)));
    if (preview === undefined) return work.terminals.open(text(threadId), Number(cols), Number(rows));
    const { part, run } = fields(preview);
    return work.previews.byHand(text(threadId), part === null ? null : text(part)).then((by) => work.terminals.open(text(threadId), Number(cols), Number(rows), { ...by, run: run === true }));
  }, ours);
  registry.register("code.plays", (params) => ({ plays: work.plays(looked(text(fields(params).threadId)), text(fields(params).path)) }), ours);
  registry.register("terminal.close", async (params) => {
    await work.terminals.close(text(fields(params).threadId), text(fields(params).id));
    return {};
  }, ours);
  registry.register("code.search", (params) => {
    const { threadId, by, query, unsaved } = fields(params);
    const open = Object.entries(fields(unsaved));
    if (open.length > 200 || open.some(([, t]) => typeof t !== "string")) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.textSearch.find(looked(text(threadId)), text(by), textQuery(query), Object.fromEntries(open) as Record<string, string>);
  }, ours);
  registry.register("code.replace", (params) => {
    const { threadId, by, query, text: words, files } = fields(params);
    if (typeof words !== "string" || words.length > MAX_MESSAGE || !Array.isArray(files) || files.length > 10_000) throw new AppError("bad_request", RELOAD_MESSAGE);
    const wanted = files.map((f) => {
      const { path, version, skip } = fields(f);
      if (!Array.isArray(skip) || !skip.every(Number.isInteger)) throw new AppError("bad_request", RELOAD_MESSAGE);
      return { path: text(path), version: text(version), skip: skip as number[] };
    });
    return work.textSearch.replace(used(text(threadId)), text(by), textQuery(query), words, wanted);
  }, ours);
  registry.register("code.replaceBack", (params) => work.textSearch.takeBack(text(fields(params).threadId), text(fields(params).back)), ours);
  registry.register("files.archive", (params) => work.files.archive(looked(text(fields(params).threadId)), text(fields(params).path)));
  registry.register("files.read", (params) => {
    const { threadId, path } = fields(params);
    return work.files.read(looked(text(threadId)), text(path));
  });
  registry.register("files.find", (params) => {
    const { of, query } = fields(params);
    if (typeof query !== "string" || query.length > 200 || query.includes("\0")) throw new AppError("bad_request", RELOAD_MESSAGE);
    const { threadId, projectId } = fields(of);
    return work.files.find(threadId === undefined ? { projectId: text(projectId) } : { threadId: text(threadId) }, query);
  });
  registry.register("files.search", (params) => {
    const { threadId, query, in: where } = fields(params);
    if (typeof query !== "string" || query.length > 1000 || query.includes("\0") || (where !== "name" && where !== "text")) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.files.search(text(threadId), query, where);
  });
  registry.register("copies.list", () => work.copies.list());
  registry.register("copies.remove", (params) => {
    const { copies } = fields(params);
    if (!Array.isArray(copies) || copies.length > 1000) throw new AppError("bad_request", RELOAD_MESSAGE);
    return work.copies.remove(
      copies.map((c) => {
        const { path, seen } = fields(c);
        if (typeof seen !== "string") throw new AppError("bad_request", RELOAD_MESSAGE);
        return { path: text(path), seen };
      }),
    );
  }, ours);
  registry.register("chat.start", async (params) => {
    const projectId = text(fields(params).projectId);
    const chat = chatStart(params);
    const wrong = loopProblem(loopOf(chat.text));
    if (wrong !== null) throw new AppError("bad_request", wrong);
    const repo = away(projectId);
    const started = await (repo ? work.chats.startIn(repo, chat) : work.chats.start({ ...chat, projectId }));
    laters?.loop(started.threadId, chat.commandId, chat.text);
    return started;
  });
}
