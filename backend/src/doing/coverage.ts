import type { MethodName } from "../../../shared/protocol.ts";

/** Never to be asked for in a chat: `list.test.ts` fails when one of them gets on the list. "x.*" = all that begin so. */
export const NEVER: Record<string, readonly (MethodName | `${string}.*`)[]> = {
  "says yes for the user": ["decision.answer", "plans.start", "plans.refuse", "auto.goOn", "auto.stopFor", "auto.pause", "auto.takeOver", "auto.handBack", "switch.answer"],
  "makes the lock, guardrails or permissions looser": ["guardrails.save", "guardrails.remove", "guardrails.test", "allowances.remove", "thread.set", "project.useSettings"],
  "devices": ["devices.*"],
  "accounts, sign-ins and secrets": ["accounts.*", "signIn.*", "sshKey.make", "api.*", "jira.connect", "jira.disconnect", "slack.connect", "slack.disconnect", "google.start", "google.disconnect", "thread.account", "providers.*", "tools.save", "plugins.save", "limits.letGo", "limits.goOn", "limits.resume", "limits.stopAll", "limits.switch"],
  "data of others": ["db.*"],
  "takes back what happened in all chats": ["backups.*"],
  "the user's own terminal and editor": ["terminal.*", "outside.*", "code.save", "code.create", "code.move", "code.trash", "code.duplicate", "code.copy", "code.room", "code.unpack", "code.replace", "code.replaceBack", "code.stage", "code.discard", "code.who", "language.*"],
};

/**
 * Everything else the app can do, and why a chat has no entry for it. By full name only: a new method fails
 * `list.test.ts` until somebody puts it on the list, under NEVER, or here.
 */
export const NOT_HERE: Record<string, readonly MethodName[]> = {
  "only for the page to draw itself, or it is part of another look": [
    "agents.get", "agreed.get", "agreed.plan", "allowances.list", "artifacts.files", "artifacts.frame", "artifacts.get", "artifacts.keepPicture", "artifacts.kept", "artifacts.keep", "artifacts.page", "artifacts.writing", "artifacts.writingText", "auto.get", "switch.get",
    "automations.began", "automations.connected", "automations.refresh", "automations.today", "automations.watched", "branches.list", "branches.refresh", "changes.file", "changes.get", "changes.touches", "chats.search",
    "checklist.counts", "checklist.get", "clone.get", "code.log", "code.open", "code.plays", "code.reviewFile", "code.search", "code.state", "code.textAt", "code.versions", "problems.list", "comments.list", "computer.get", "contexts.get", "contexts.list",
    "debug.echo", "waiting.why", "decision.get", "docs.view", "files.archive", "files.find", "files.list", "files.read", "files.search", "folders.list", "given.get", "given.preview", "google.check", "google.get", "google.transcripts",
    "guardrails.list", "guardrails.stopped", "helpers.get", "helpers.items", "helpers.list", "inbox.about", "jira.board", "jira.check", "jira.get", "kube.contexts", "kube.namespaces", "kube.targets", "kube.variables",
    "limits.chat", "limits.program", "limits.offer", "sshKey.get", "sshKey.check", "tools.calls", "codemap.places", "codemap.api", "codemap.unread", "codemap.group", "codemap.get", "codemap.file", "codemap.part", "codemap.find", "commands.beside", "memory.all", "memory.list", "memory.ofChat", "memory.places", "models.list", "notes.list", "notices.list", "plans.check", "plans.get", "preview.get", "preview.has", "preview.seen", "programs.list", "project.settings",
    "pull.more", "pull.branches", "pull.changes", "pull.commits", "pull.file", "pull.revisions", "repos.map", "repos.refresh", "pull.again", "project.setupFolders", "repos.state", "reviews.changes", "reviews.file", "reviews.fixed", "reviews.notes", "reviews.remarks",
    "rules.count", "rules.get", "rules.list", "rules.newest", "sessions.bringing", "sessions.list", "sessions.look", "setup.get", "skills.list", "skillsRepo.look", "slack.channels", "slack.check", "slack.get",
    "version.get", "version.look", "team.counts", "thread.added", "thread.context", "thread.has", "thread.history", "thread.money", "thread.raw", "thread.rawFind", "thread.rawHelper", "thread.rawMore", "thread.step", "thread.rawText", "thread.usage", "ticket.chats", "later.list",
  ],
  "Claude has a tool or a way of its own for it": [
    "problems.check", "workflows.get", "workflows.envs", "workflows.related", "workflows.runs", "workflows.run", "workflows.log", "workflows.start", "workflows.again", "workflows.stop", "later.add", "later.change", "later.remove", "later.now", "programs.start", "programs.stop", "programs.again", "programs.longer", "programs.forget", "artifacts.rename", "artifacts.save", "artifacts.toRepo",
    "codemap.again", "codemap.link", "memory.save", "memory.remove", "memory.back", "checklist.change", "agreed.change", "notes.save", "notes.remove", "code.message", "pull.write", "plans.save", "automations.write", "chat.connect", "chat.disconnect",
  ],
  "it is the user's word to an agent, or about what one wrote": [
    "helpers.tell", "helpers.stop", "command.stop", "checklist.goOn", "waiting.change", "waiting.now", "waiting.remove", "comments.save", "comments.remove", "artifacts.comment", "thread.takeBack", "thread.tryAgain", "changes.undo",
    "pull.answer", "pull.change", "pull.fix", "pull.leave", "reviews.fix", "reviews.write", "reviews.remove", "reviews.reword", "computer.startAnyway",
  ],
  "agents have the tool servers for it, with its own guardrails; the rest there is the user's own": [
    "servers.save", "servers.remove", "servers.try", "servers.connect", "servers.trust", "servers.disconnect", "servers.fixKey", "servers.stopAgents", "servers.keyFiles", "servers.scan", "servers.saved", "servers.terminal", "servers.overview", "servers.about", "servers.act", "servers.logs", "servers.readLog", "servers.endLog", "servers.tunnels", "servers.openPort", "servers.closePort", "servers.folder", "servers.readFile", "servers.writeFile", "servers.files", "servers.transfers", "servers.download", "servers.beginUpload", "servers.endUpload", "servers.stopTransfer", "servers.clearTransfers", "servers.commands", "servers.keepCommand", "servers.forgetCommand", "servers.run", "servers.watchRun", "servers.stopRun", "servers.past", "servers.pastOne", "servers.clearPast", "docker.look", "docker.usage", "docker.space", "docker.act", "docker.clean", "docker.about", "docker.logs", "docker.shell", "docker.open", "cluster.profiles", "cluster.add", "cluster.forget", "cluster.overview", "cluster.rows", "cluster.kinds", "cluster.detail", "cluster.text", "cluster.act", "cluster.apply", "cluster.logs", "cluster.shell", "cluster.openPort",
  ],
  "a second way to what is on the list": ["code.commitFiles", "pull.open", "pull.take", "pull.putAway", "reviews.reply", "reviews.sendOne", "reviews.open", "reviews.stop", "automations.reply", "automations.stop", "plugins.addFound"],
  "what agents are told or may do in every chat is changed on its own page, where Claude helps to write it": [
    "rules.save", "agents.save", "agents.remove", "agents.write", "agents.written", "rules.remove", "rules.add", "rules.ask", "rules.talk", "rules.getNewest", "docs.write", "docs.send", "repos.update", "repos.sendUpdate", "setup.rulesRepo", "plugins.renew",
  ],
  "brings what others wrote or said into the chat: the user picks it": ["contexts.attach", "contexts.sum", "contexts.rename", "contexts.remove", "google.read", "meeting.read", "slack.read", "slack.search", "pull.attach"],
  "needs a look or a pick on the page": [
    "workflows.auto", "workflows.remove", "workflows.removeKept", "workflows.clear", "plugins.run", "plugins.stop",
    "inbox.mark", "mac.volume", "mac.rest", "computer.lid", "version.update",
    "preview.command", "preview.add", "preview.part", "preview.python", "preview.start", "preview.step", "preview.stop", "project.open", "project.moved", "project.setupFrom", "sessions.bring", "sessions.copy", "sessions.open", "sessions.stop", "thread.fork", "thread.model",
    "artifacts.pin", "artifacts.goBack", "artifacts.bringBack", "code.rejectBack", "tools.test", "jobs.stop", "jobs.forget", "automations.written", "pull.written",
  ],
  "ends a card that runs: only the user": ["doing.stop"],
};
