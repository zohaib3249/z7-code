import type { DatabaseSync } from "node:sqlite";
import { freeName, nameFromWork } from "../../../shared/agentNames.ts";
import { AppError } from "../lib/errors.ts";

/** SQL, or what SQL can't say. */
type Step = string | ((db: DatabaseSync) => void);

/**
 * Ordered schema changes. Entry N (0-based) moves the DB to `PRAGMA user_version = N + 1`.
 * Never edit an entry that has shipped; append a new one. Other areas append their own tables here.
 */
export const migrations: readonly Step[] = [
  // 1 — chats: projects, threads, runs (shared with background), items, checkpoints, events, receipts
  `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    root_path TEXT NOT NULL,
    default_model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE UNIQUE INDEX projects_root_live ON projects(root_path) WHERE deleted_at IS NULL;

  CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT,
    runtime_mode TEXT NOT NULL,
    interaction_mode TEXT NOT NULL DEFAULT 'default',
    agent_type TEXT,
    agent_snapshot_json TEXT,
    run_state TEXT NOT NULL DEFAULT 'idle',
    workspace_kind TEXT NOT NULL,
    branch_is_temporary INTEGER NOT NULL DEFAULT 0,
    base_ref TEXT,
    branch TEXT,
    worktree_path TEXT,
    worktree_state TEXT NOT NULL DEFAULT 'none',
    claude_session_id TEXT,
    claude_session_ready INTEGER NOT NULL DEFAULT 0,
    claude_pid INTEGER,
    next_run_ordinal INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    deleted_at TEXT
  );
  CREATE INDEX threads_project_updated ON threads(project_id, updated_at);
  CREATE INDEX threads_worktree ON threads(worktree_path) WHERE worktree_path IS NOT NULL;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    ordinal INTEGER NOT NULL,
    user_item_id TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL,
    model TEXT NOT NULL,
    claude_session_id TEXT,
    queue_position INTEGER,
    queue_held INTEGER NOT NULL DEFAULT 0,
    requested_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    stop_requested_at TEXT,
    error_class TEXT,
    error_text TEXT,
    usage_limit_reset_at TEXT,
    continuation_of_run_id TEXT,
    usage_json TEXT,
    reported_cost_usd REAL,
    cost_usd REAL,
    checkpoint_before TEXT,
    checkpoint_after TEXT
  );
  CREATE UNIQUE INDEX runs_thread_ordinal ON runs(thread_id, ordinal);
  CREATE INDEX runs_thread_status ON runs(thread_id, status);
  CREATE UNIQUE INDEX runs_one_active ON runs(thread_id) WHERE status IN ('starting','running','waiting');

  CREATE TABLE items (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    run_id TEXT REFERENCES runs(id),
    position INTEGER NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    native_id TEXT,
    parent_item_id TEXT,
    text TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX items_thread_position ON items(thread_id, position);
  CREATE INDEX items_run ON items(run_id, position);
  CREATE INDEX items_native ON items(thread_id, native_id);
  CREATE INDEX items_pending ON items(thread_id, status) WHERE status = 'pending';

  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    run_id TEXT REFERENCES runs(id),
    kind TEXT NOT NULL,
    git_ref TEXT NOT NULL,
    commit_sha TEXT,
    status TEXT NOT NULL,
    files_json TEXT NOT NULL,
    captured_at TEXT NOT NULL
  );
  CREATE INDEX checkpoints_thread ON checkpoints(thread_id, captured_at);

  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT,
    project_id TEXT,
    type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    command_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX events_thread_seq ON events(thread_id, seq);

  CREATE TABLE command_receipts (
    command_id TEXT PRIMARY KEY,
    thread_id TEXT,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    result_json TEXT,
    result_seq INTEGER,
    error_text TEXT,
    created_at TEXT NOT NULL
  );
  `,
  // 2 — the user's answer about a repo's own Claude settings
  `
  ALTER TABLE projects ADD COLUMN settings_use TEXT;
  ALTER TABLE projects ADD COLUMN settings_hash TEXT;
  `,
  // 3 — app settings, one row per setting that differs from the default
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 4 — what waits for the user
  `
  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    key TEXT NOT NULL UNIQUE,
    thread_id TEXT,
    project_id TEXT,
    title TEXT NOT NULL,
    details_json TEXT NOT NULL,
    status TEXT NOT NULL,
    answer_json TEXT,
    command_id TEXT,
    gone_reason TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX decisions_open ON decisions(status) WHERE status IN ('open', 'answering');
  CREATE INDEX decisions_thread ON decisions(thread_id);
  `,
  // 5 — GitHub accounts and their repos, as last seen; which repo a folder is
  `
  CREATE TABLE github_accounts (
    host TEXT NOT NULL,
    login TEXT NOT NULL,
    state TEXT NOT NULL,
    checked_at TEXT,
    PRIMARY KEY (host, login)
  );
  CREATE TABLE github_repos (
    host TEXT NOT NULL,
    login TEXT NOT NULL,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    private INTEGER NOT NULL,
    archived INTEGER NOT NULL,
    fork INTEGER NOT NULL,
    default_branch TEXT,
    pushed_at TEXT,
    PRIMARY KEY (host, login, owner, name)
  );
  ALTER TABLE projects ADD COLUMN repo_key TEXT;
  `,
  // 6 — guardrails for every repo, what they stopped, and chats whose limit the user raised
  `
  CREATE TABLE guardrails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL,
    rule TEXT NOT NULL
  );
  INSERT INTO guardrails (level, rule) VALUES
    ('never', 'delete folders'),
    ('never', 'publish packages'),
    ('ask', 'change the database'),
    ('ask', 'install packages'),
    ('ask', 'open websites except github.com');
  CREATE TABLE guard_stops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    thread_id TEXT,
    project_id TEXT,
    agent TEXT NOT NULL,
    words TEXT NOT NULL,
    guardrail TEXT NOT NULL,
    times INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX guard_stops_at ON guard_stops(at);
  CREATE TABLE chat_limits (
    thread_id TEXT PRIMARY KEY,
    more_dollars REAL NOT NULL DEFAULT 0,
    more_minutes REAL NOT NULL DEFAULT 0
  );
  `,
  // 7 — clones, so one that was cut off is known after a restart, with the message waiting for it
  `
  CREATE TABLE clones (
    repo_key TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    folder TEXT NOT NULL,
    state TEXT NOT NULL,
    problem_kind TEXT,
    problem_text TEXT,
    project_id TEXT REFERENCES projects(id),
    first_message_json TEXT,
    thread_id TEXT REFERENCES threads(id),
    updated_at TEXT NOT NULL
  );
  `,
  // 8 — Jira, the user's own tool servers (their secrets are in the Keychain), and money per day
  `
  CREATE TABLE jira (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    site TEXT NOT NULL,
    email TEXT NOT NULL,
    account_id TEXT NOT NULL,
    name TEXT NOT NULL,
    state TEXT NOT NULL,
    checked_at TEXT NOT NULL
  );
  CREATE TABLE tool_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    is_on INTEGER NOT NULL,
    fields_json TEXT NOT NULL,
    tested_json TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE day_limits (
    day TEXT PRIMARY KEY,
    more_dollars REAL NOT NULL
  );
  -- What Claude cost outside of chats: writing an agent, a rule, a reply.
  CREATE TABLE helper_costs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    what TEXT NOT NULL,
    dollars REAL NOT NULL
  );
  CREATE INDEX runs_completed ON runs(completed_at);
  `,
  // 9 — new chat: the way it works, the separate copy each branch has, and what is attached to messages
  `
  ALTER TABLE threads ADD COLUMN mode TEXT;
  CREATE TABLE copies (
    path TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    branch TEXT NOT NULL COLLATE NOCASE,
    state TEXT NOT NULL,
    is_new INTEGER NOT NULL,
    base_branch TEXT,
    base_sha TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX copies_branch ON copies(project_id, branch);
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    thread_id TEXT REFERENCES threads(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_thread ON attachments(thread_id);
  `,
  `
  -- What Claude does for a page outside of any chat: writing an agent, proposing rules, checking notes.
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    -- The click that started it, so it starts once.
    command_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    project_id TEXT,
    -- What it is about within its kind, for example one rule file.
    about TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped')),
    asked_json TEXT NOT NULL,
    result_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX jobs_kind ON jobs(kind, project_id, about, created_at);
  `,
  // 11 — chats: what the user always allows in one, notes on lines of its changes, and answers whose changes were undone
  `
  CREATE TABLE chat_allowances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    words TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (thread_id, kind)
  );
  CREATE TABLE line_comments (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    path TEXT NOT NULL,
    side TEXT NOT NULL,
    line INTEGER NOT NULL,
    code TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    run_id TEXT
  );
  CREATE INDEX line_comments_thread ON line_comments(thread_id);
  ALTER TABLE runs ADD COLUMN undone_at TEXT;
  `,
  // 12: what was written on GitHub, so the same click can't do it twice, also after a crash in the middle
  `
  CREATE TABLE github_writes (
    command_id TEXT PRIMARY KEY,
    what TEXT NOT NULL,
    result_json TEXT,
    at TEXT NOT NULL
  );
  `,
  // 13: automations: what they are, what they did, what GitHub and Jira showed last, and notes for the team's pages
  `
  CREATE TABLE automations (
    id TEXT PRIMARY KEY,
    own INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    fields_json TEXT NOT NULL,
    turned_on_at TEXT,
    next_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE automation_runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    subject TEXT,
    state TEXT NOT NULL,
    said TEXT NOT NULL,
    thread_id TEXT,
    chat_run_id TEXT,
    data_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    ended_at TEXT,
    UNIQUE (automation_id, event_key)
  );
  CREATE INDEX automation_runs_state ON automation_runs(state);
  CREATE INDEX automation_runs_subject ON automation_runs(subject, created_at);
  CREATE TABLE watched (
    key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    open INTEGER NOT NULL,
    data_json TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE watch_events (
    key TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    kind TEXT NOT NULL,
    who TEXT NOT NULL,
    text TEXT NOT NULL,
    data_json TEXT NOT NULL,
    old INTEGER NOT NULL,
    at TEXT NOT NULL,
    seen_at TEXT NOT NULL
  );
  CREATE INDEX watch_events_subject ON watch_events(subject, at);
  CREATE INDEX watch_events_seen ON watch_events(seen_at);
  CREATE TABLE watch_sources (
    source TEXT PRIMARY KEY,
    first_at TEXT NOT NULL,
    read_at TEXT NOT NULL,
    pause_until TEXT,
    problem TEXT
  );
  CREATE TABLE ticket_repos (
    jira_project TEXT PRIMARY KEY,
    repo_json TEXT NOT NULL
  );
  CREATE TABLE repo_notes (
    id TEXT PRIMARY KEY,
    repo_key TEXT NOT NULL,
    branch TEXT NOT NULL,
    text TEXT NOT NULL,
    thread_id TEXT,
    created_at TEXT NOT NULL,
    done_at TEXT
  );
  CREATE INDEX repo_notes_branch ON repo_notes(repo_key, branch);
  `,
  // 14: a repo is cloned by its first chat. It is in the list from then on; a row here = it is not on this computer yet
  `
  DROP TABLE clones;
  CREATE TABLE clones (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    host TEXT NOT NULL,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    problem_kind TEXT,
    problem_text TEXT
  );
  `,
  // 15: the way of working each answer was given in, and what a chat that is not working says in the left bar
  `
  ALTER TABLE runs ADD COLUMN mode TEXT;
  ALTER TABLE threads ADD COLUMN badge TEXT;
  `,
  // 16: what agents make to look at. A row of artifact_versions is never changed, only added
  `
  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    language TEXT,
    project_id TEXT,
    repo TEXT,
    thread_id TEXT,
    chat TEXT,
    version INTEGER NOT NULL,
    pinned_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX artifacts_thread ON artifacts(thread_id);
  CREATE INDEX artifacts_updated ON artifacts(updated_at);
  CREATE TABLE artifact_versions (
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    made_by TEXT NOT NULL,
    thread_id TEXT,
    note TEXT NOT NULL,
    text TEXT NOT NULL,
    size INTEGER NOT NULL,
    start TEXT NOT NULL,
    files_json TEXT NOT NULL,
    secrets INTEGER NOT NULL,
    unfinished INTEGER NOT NULL,
    command_id TEXT,
    at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, n)
  );
  CREATE INDEX artifact_versions_thread ON artifact_versions(thread_id);
  CREATE INDEX artifact_versions_command ON artifact_versions(command_id);
  CREATE TABLE artifact_files (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    bytes BLOB NOT NULL
  );
  CREATE INDEX artifact_files_of ON artifact_files(artifact_id);
  CREATE TABLE artifact_pictures (
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    dark INTEGER NOT NULL,
    version INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (artifact_id, dark)
  );
  CREATE TABLE artifact_writing (
    call_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    json TEXT NOT NULL
  );
  `,
  // 17: files the user changed while Claude was working, until Claude is told
  `
  CREATE TABLE changed_by_user (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    PRIMARY KEY (thread_id, path)
  );
  `,
  // 18: how the page of a repo is started, and what of it still ran when the app was cut off
  `
  CREATE TABLE previews (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    command TEXT NOT NULL,
    folder TEXT NOT NULL,
    with_files INTEGER NOT NULL
  );
  CREATE TABLE preview_processes (
    pid INTEGER PRIMARY KEY,
    started TEXT NOT NULL
  );
  `,
  // 19: parts of a chat's work that were given to a chat in another repo, until the result is passed back
  `
  CREATE TABLE repo_work (
    id TEXT PRIMARY KEY,
    from_thread TEXT NOT NULL,
    to_thread TEXT NOT NULL,
    repo TEXT NOT NULL,
    run_id TEXT NOT NULL,
    told_at TEXT
  );
  CREATE INDEX repo_work_to ON repo_work(to_thread);
  `,
  // 20: which ticket a chat is about, with the ticket as it was last read. Chats that automations and the Inbox began for one are filled in.
  `
  CREATE TABLE ticket_chats (
    thread_id TEXT PRIMARY KEY,
    ticket TEXT NOT NULL,
    title TEXT NOT NULL,
    data_json TEXT,
    read_at TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX ticket_chats_ticket ON ticket_chats(ticket);
  INSERT OR IGNORE INTO ticket_chats (thread_id, ticket, title, at)
    SELECT r.thread_id, substr(r.subject, 8), COALESCE((SELECT json_extract(w.data_json, '$.title') FROM watched w WHERE w.key = r.subject), ''), r.created_at
      FROM automation_runs r WHERE r.subject LIKE 'ticket:%' AND r.thread_id IS NOT NULL ORDER BY r.created_at;
  INSERT OR IGNORE INTO ticket_chats (thread_id, ticket, title, at)
    SELECT thread_id, json_extract(details_json, '$.key'), json_extract(details_json, '$.title'), created_at FROM decisions WHERE kind = 'ticket' AND thread_id IS NOT NULL;
  `,
  // 21: the user's Slack and Google accounts (no token: those are in the Keychain), and what was said there or in a meeting, for messages
  `
  CREATE TABLE slack (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    team TEXT NOT NULL,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    user_id TEXT NOT NULL,
    missing_json TEXT NOT NULL,
    state TEXT NOT NULL,
    checked_at TEXT NOT NULL
  );
  CREATE TABLE google (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    client_id TEXT NOT NULL,
    email TEXT NOT NULL,
    state TEXT NOT NULL,
    checked_at TEXT NOT NULL
  );
  CREATE TABLE contexts (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    place TEXT NOT NULL,
    at TEXT,
    people_json TEXT NOT NULL,
    link TEXT,
    text TEXT NOT NULL,
    lines_json TEXT,
    note TEXT,
    summary TEXT,
    size INTEGER NOT NULL,
    added_at TEXT,
    created_at TEXT NOT NULL
  );
  ALTER TABLE attachments ADD COLUMN context_json TEXT;
  `,
  // Auto: work that goes on by itself to a pull request, and what the user says to one agent. `text` null = stop.
  `
  CREATE TABLE auto_chats (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id),
    stop TEXT NOT NULL
  );
  CREATE TABLE auto_rounds (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    state TEXT NOT NULL,
    data_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX auto_rounds_thread ON auto_rounds(thread_id);
  CREATE TABLE helper_notes (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    item_id TEXT NOT NULL,
    text TEXT,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX helper_notes_item ON helper_notes(item_id);
  `,
  // Putting copies of repos away. `removed_at` = by the app, its chats get it back; `merged_sha` = what a merged pull request
  // had in it; `packages_json` = folders in it that came from the user's own folder and take no room, with their inode.
  `
  ALTER TABLE copies ADD COLUMN used_at TEXT;
  ALTER TABLE copies ADD COLUMN removed_at TEXT;
  ALTER TABLE copies ADD COLUMN merged_sha TEXT;
  ALTER TABLE copies ADD COLUMN packages_json TEXT;
  `,
  // The settings files (`.env`) a copy got from the user's folder: size and time of each, never what is in them.
  `
  ALTER TABLE copies ADD COLUMN settings_json TEXT;
  `,
  // Small pictures of artifacts are made again: these show an older look.
  "DELETE FROM artifact_pictures;",
  // What the user wrote on lines of a pull request and did not send yet, with the lines to find them again; and the chat it is changed in.
  `
  CREATE TABLE pull_drafts (
    id TEXT PRIMARY KEY,
    pull TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    path TEXT NOT NULL,
    place_json TEXT NOT NULL,
    code TEXT NOT NULL,
    line_before TEXT,
    line_after TEXT,
    text TEXT NOT NULL,
    sending_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX pull_drafts_pull ON pull_drafts(pull);
  CREATE TABLE pull_chats (
    pull TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL
  );
  `,
  // The port the page of a repo always has, when the user said one.
  "ALTER TABLE previews ADD COLUMN port INTEGER;",
  // Databases: how to connect (never a password), saved queries, and what was run. `has_password` = one is in the Keychain.
  `
  CREATE TABLE db_connections (
    id TEXT PRIMARY KEY,
    fields_json TEXT NOT NULL,
    has_password INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE db_saved (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sql TEXT NOT NULL,
    connection_id TEXT,
    database TEXT,
    at TEXT NOT NULL
  );
  CREATE TABLE db_past (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sql TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    database TEXT,
    at TEXT NOT NULL,
    ms INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    rows INTEGER
  );
  `,
  // Parts of a chat's work are chats of their own, but belong to it: `part_of` = the chat that leads. Which side has to be merged first, as its agent said. Whether an account may push.
  `
  ALTER TABLE threads ADD COLUMN part_of TEXT;
  UPDATE threads SET part_of = (SELECT from_thread FROM repo_work WHERE to_thread = threads.id ORDER BY rowid LIMIT 1);
  ALTER TABLE repo_work ADD COLUMN merge_first TEXT;
  ALTER TABLE repo_work ADD COLUMN merge_why TEXT;
  ALTER TABLE github_repos ADD COLUMN push INTEGER;
  `,
  // Chats whose session of Claude is also used in the terminal. `older_json` = where the messages begin that were not read yet;
  // `copy_of` = the session the next message makes a copy of, because this one is open elsewhere.
  `
  CREATE TABLE claude_sessions (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id),
    older_json TEXT,
    copy_of TEXT
  );
  `,
  // Repos inside a repo that got a worktree in a copy of it: their branch there, by their path (`InnerCopy`).
  `
  ALTER TABLE copies ADD COLUMN inner_json TEXT;
  `,
  // Messages for later in a chat. `day` = the day `next_at` is for, or the last one was; `over` = its answer was counted.
  `
  CREATE TABLE laters (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    by TEXT NOT NULL,
    text TEXT NOT NULL,
    why TEXT,
    attachments_json TEXT NOT NULL,
    comments_json TEXT NOT NULL,
    repeat_json TEXT,
    until_json TEXT,
    next_at TEXT,
    day TEXT,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    missed INTEGER NOT NULL DEFAULT 0,
    last_run TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX laters_thread ON laters(thread_id);
  CREATE TABLE later_runs (
    run_id TEXT PRIMARY KEY,
    later_id TEXT NOT NULL REFERENCES laters(id) ON DELETE CASCADE,
    over INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX items_notices ON items(created_at) WHERE type = 'notice';
  `,
  // Started from an entry of a launch file, or all apps together, in place of a command.
  "ALTER TABLE previews ADD COLUMN entry TEXT;",
  // Programs of a chat that go on after the answer (later/running.ts).
  `
  CREATE TABLE chat_programs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    by TEXT NOT NULL,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    folder TEXT NOT NULL,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    until_at TEXT,
    code INTEGER,
    tail TEXT NOT NULL DEFAULT '',
    held_json TEXT NOT NULL DEFAULT '[]',
    wake_json TEXT,
    closed_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX chat_programs_thread ON chat_programs(thread_id);
  `,
  // How much of Claude's own limits is used, what stops everything now, chats that may go on all the same, answers that were stopped, and what the user was told.
  `
  CREATE TABLE claude_windows (id TEXT PRIMARY KEY, name TEXT NOT NULL, percent REAL NOT NULL, resets_at TEXT, seen_at TEXT NOT NULL);
  CREATE TABLE limit_stops (
    id TEXT PRIMARY KEY,
    why TEXT NOT NULL UNIQUE,
    mark REAL,
    until TEXT,
    waits INTEGER NOT NULL DEFAULT 0,
    lifted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE limit_passes (stop_id TEXT NOT NULL REFERENCES limit_stops(id) ON DELETE CASCADE, thread_id TEXT NOT NULL, PRIMARY KEY (stop_id, thread_id));
  CREATE TABLE limit_runs (run_id TEXT PRIMARY KEY);
  CREATE TABLE limit_notices (id TEXT PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
  `,
  // Chats from which nothing is sent: `no` = not at all, `ask` = after the user's yes, `ok` = they said yes at `since`.
  `
  CREATE TABLE kept_here (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id),
    state TEXT NOT NULL,
    since TEXT NOT NULL
  );
  `,
  // A limit counts once: what was reached last, for the page. There are no limits on money any more: what waits because of one ends.
  `
  CREATE TABLE limit_last (why TEXT PRIMARY KEY, mark REAL NOT NULL, at TEXT NOT NULL);
  INSERT INTO limit_last (why, mark, at) SELECT why, mark, created_at FROM limit_stops WHERE why IN ('five_hour', 'seven_day') AND mark IS NOT NULL;
  DELETE FROM settings WHERE key IN ('dollarsPerChat', 'dollarsPerDay') OR (key = 'stopAtFiveHours' AND EXISTS (SELECT 1 FROM limit_stops WHERE why = 'five_hour')) OR (key = 'stopAtWeek' AND EXISTS (SELECT 1 FROM limit_stops WHERE why = 'seven_day'));
  DELETE FROM limit_passes WHERE stop_id IN (SELECT id FROM limit_stops WHERE why = 'day' OR (why IN ('five_hour', 'seven_day') AND lifted = 1));
  DELETE FROM limit_stops WHERE why = 'day' OR (why IN ('five_hour', 'seven_day') AND lifted = 1);
  DELETE FROM limit_notices WHERE id LIKE 'stop:day:%' OR id LIKE 'warn:day:%';
  UPDATE decisions SET status = 'gone', gone_reason = 'There is no limit on money any more.', answered_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE kind = 'limit' AND status IN ('open', 'answering') AND json_extract(details_json, '$.what') IN ('money', 'day');
  UPDATE items SET status = 'cancelled' WHERE status = 'pending' AND id LIKE '%:money';
  UPDATE runs SET error_text = 'Claude stopped at a limit on money. There is none any more: write a message to go on.' WHERE error_class = 'money_limit';
  UPDATE laters SET until_json = json_object('kind', 'times', 'n', sent + 10) WHERE json_extract(until_json, '$.kind') = 'dollars';
  `,
  // How a database encrypts and which way leads to it is found out when it connects. The old "no" was only what the form
  // started with; nothing is lost where it was meant: without encryption is still tried when the database has none.
  // `local_port` = its own port on this computer. `last_failure_json` = where connecting stopped last, without secrets.
  `
  UPDATE db_connections SET fields_json = json_set(fields_json, '$.encrypt', 'auto') WHERE json_extract(fields_json, '$.encrypt') = 'no' AND json_extract(fields_json, '$.kind') <> 'sqlite';
  UPDATE db_connections SET fields_json = json_set(fields_json, '$.way.how', 'auto') WHERE json_extract(fields_json, '$.way.by') = 'kube';
  ALTER TABLE db_connections ADD COLUMN local_port INTEGER;
  ALTER TABLE db_connections ADD COLUMN last_failure_json TEXT;
  `,
  // On prod the user says yes once before our helper runs in a pod of it.
  `
  ALTER TABLE db_connections ADD COLUMN helper_ok INTEGER NOT NULL DEFAULT 0;
  `,
  // The checklist of a chat, over all its answers.
  `
  CREATE TABLE checklists (thread_id TEXT PRIMARY KEY, data_json TEXT NOT NULL);
  `,
  // Done with for now: the chat stands small at the end of the list until something new happens in it.
  `
  ALTER TABLE threads ADD COLUMN settled_at TEXT;
  `,
  // More than one account for a program. `threads.account` null = the usual one. Claude's limits are those of an account,
  // and so is a stop because of them; for all other stops it is ''.
  `
  ALTER TABLE threads ADD COLUMN account TEXT;
  CREATE TABLE account_windows (account TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, percent REAL NOT NULL, resets_at TEXT, seen_at TEXT NOT NULL, PRIMARY KEY (account, id));
  INSERT INTO account_windows SELECT 'main', id, name, percent, resets_at, seen_at FROM claude_windows ORDER BY rowid;
  DROP TABLE claude_windows;
  CREATE TABLE stops_new (
    id TEXT PRIMARY KEY,
    why TEXT NOT NULL,
    account TEXT NOT NULL DEFAULT '',
    mark REAL,
    until TEXT,
    waits INTEGER NOT NULL DEFAULT 0,
    lifted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (why, account)
  );
  INSERT INTO stops_new SELECT id, why, CASE WHEN why IN ('five_hour', 'seven_day') THEN 'main' ELSE '' END, mark, until, waits, lifted, created_at FROM limit_stops;
  CREATE TEMP TABLE passes_kept AS SELECT stop_id, thread_id FROM limit_passes;
  DROP TABLE limit_passes;
  DROP TABLE limit_stops;
  ALTER TABLE stops_new RENAME TO limit_stops;
  CREATE TABLE limit_passes (stop_id TEXT NOT NULL REFERENCES limit_stops(id) ON DELETE CASCADE, thread_id TEXT NOT NULL, PRIMARY KEY (stop_id, thread_id));
  INSERT INTO limit_passes SELECT stop_id, thread_id FROM passes_kept;
  DROP TABLE passes_kept;
  `,
  // Plugins and skills the user added; their files are in the folder `plugins`, by id. `plugin` = it came with one.
  `
  CREATE TABLE plugins (id TEXT PRIMARY KEY, data_json TEXT NOT NULL, is_on INTEGER NOT NULL DEFAULT 1, added_at TEXT NOT NULL);
  ALTER TABLE tool_servers ADD COLUMN plugin TEXT;
  `,
  // What the program last said about how much of the chat it has in view.
  `ALTER TABLE threads ADD COLUMN context TEXT;`,
  // Services for models with an API key or at an own address. The keys are in the Keychain.
  `
  CREATE TABLE api_connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    service TEXT NOT NULL,
    kind TEXT NOT NULL,
    url TEXT NOT NULL,
    has_key INTEGER NOT NULL DEFAULT 0,
    is_on INTEGER NOT NULL DEFAULT 1,
    models_json TEXT NOT NULL,
    tested_json TEXT,
    updated_at TEXT NOT NULL
  );
  `,
  // The phone and other devices of the user. Of the secret each one has, only the hash.
  `
  CREATE TABLE linked_devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    hash BLOB NOT NULL,
    added_at TEXT NOT NULL,
    seen_at TEXT NOT NULL
  );
  `,
  // A part of a chat's work can ask for more work itself: which one did, and how often it was passed on before.
  `
  ALTER TABLE repo_work ADD COLUMN asked_by TEXT;
  ALTER TABLE repo_work ADD COLUMN hop INTEGER NOT NULL DEFAULT 0;
  `,
  // Runs of a repo's `.github/workflows` on this computer. Their logs and files lie in the app's folder.
  `
  CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    file TEXT NOT NULL,
    name TEXT NOT NULL,
    event TEXT NOT NULL,
    inputs_json TEXT NOT NULL,
    branch TEXT NOT NULL,
    sha TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    unsaved INTEGER NOT NULL DEFAULT 0,
    by_whom TEXT NOT NULL,
    state TEXT NOT NULL,
    note TEXT,
    jobs_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    seen INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT
  );
  CREATE INDEX workflow_runs_project ON workflow_runs(project_id, created_at);
  -- Run by themselves after each commit.
  CREATE TABLE workflow_auto (
    project_id TEXT NOT NULL REFERENCES projects(id),
    file TEXT NOT NULL,
    PRIMARY KEY (project_id, file)
  );
  `,
  // Servers and clusters. Passwords are in the Keychain; of a key only its path is here.
  `
  CREATE TABLE servers (
    id TEXT PRIMARY KEY,
    fields_json TEXT NOT NULL,
    has_secret INTEGER NOT NULL DEFAULT 0,
    -- What the user said yes to: "ssh-ed25519 AAAA…".
    host_key TEXT,
    created_at TEXT NOT NULL
  );
  -- Where agents may in. No row = not at all.
  CREATE TABLE agent_access (
    -- "server:<id>" or "cluster:<name>".
    place TEXT PRIMARY KEY,
    may TEXT NOT NULL,
    -- Null = all of them.
    namespaces_json TEXT,
    -- Null = every chat, and until the user switches it off.
    thread_id TEXT,
    until TEXT
  );
  CREATE TABLE server_commands (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    servers_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE server_past (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    by TEXT NOT NULL,
    thread_id TEXT,
    agent TEXT,
    -- As in agent_access; the name stays when the server is removed.
    place TEXT NOT NULL,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    -- The end of what it wrote, without passwords.
    result TEXT,
    how TEXT,
    code INTEGER,
    ms INTEGER
  );
  CREATE INDEX server_past_place ON server_past (place, id);
  `,
  // What a chat was told last, and at the start of its conversation (chats/sentPrompts.ts).
  `
  CREATE TABLE sent_prompts (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    began TEXT,
    now TEXT NOT NULL
  );
  `,
  // The agent an answer was given by, as the user knows it.
  `ALTER TABLE runs ADD COLUMN agent TEXT;`,
  // The Inbox: what was looked at and put away, and issues and talks that name the user. '*' = what came before that is no news.
  `
  CREATE TABLE inbox_marks (
    key TEXT PRIMARY KEY,
    seen_at TEXT,
    archived_at TEXT
  );
  INSERT INTO inbox_marks (key, seen_at) VALUES ('*', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  CREATE TABLE inbox_about (
    key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    place TEXT NOT NULL,
    url TEXT NOT NULL
  );
  CREATE INDEX watch_events_at ON watch_events(at);
  `,
  // What somebody ticked, typed or saved inside an artifact. Not a version: it belongs to whoever uses it.
  `CREATE TABLE artifact_kept (
    artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    at TEXT NOT NULL
  );`,
  // Facts for later (memory/memory.ts). `owner` '' = every repo. `memories_words` is what is searched.
  `
  CREATE TABLE memories (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL CHECK (level IN ('app', 'repo', 'chat')),
    owner TEXT NOT NULL,
    topic TEXT NOT NULL,
    topic_key TEXT NOT NULL,
    text TEXT NOT NULL,
    priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 3),
    said_by TEXT NOT NULL CHECK (said_by IN ('user', 'agent')),
    files TEXT NOT NULL DEFAULT '{}',
    thread_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    gone_at TEXT
  );
  CREATE UNIQUE INDEX memories_topic ON memories(level, owner, topic_key) WHERE gone_at IS NULL;
  CREATE INDEX memories_thread ON memories(thread_id);
  CREATE TABLE memories_before (
    memory INTEGER NOT NULL REFERENCES memories(n) ON DELETE CASCADE,
    text TEXT NOT NULL,
    said_by TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX memories_before_memory ON memories_before(memory);
  CREATE VIRTUAL TABLE memories_words USING fts5(topic, text, tokenize = 'porter unicode61 remove_diacritics 2');
  CREATE TRIGGER memories_new AFTER INSERT ON memories BEGIN
    INSERT INTO memories_words (rowid, topic, text) VALUES (new.n, new.topic, new.text);
  END;
  CREATE TRIGGER memories_other AFTER UPDATE OF topic, text ON memories BEGIN
    UPDATE memories_words SET topic = new.topic, text = new.text WHERE rowid = new.n;
  END;
  CREATE TRIGGER memories_out AFTER DELETE ON memories BEGIN
    DELETE FROM memories_words WHERE rowid = old.n;
  END;
  `,
  // What a saved query is for, in the user's words.
  `ALTER TABLE db_saved ADD COLUMN about TEXT NOT NULL DEFAULT '';`,
  // On Auto the agent of a chat can hand it to another one. `base_json` = the one the user picked.
  `
  CREATE TABLE agent_switches (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    base_json TEXT NOT NULL,
    agent TEXT,
    used INTEGER NOT NULL,
    next_json TEXT
  );
  `,
  // The user is asked first now. `no` = they did not want it, `next_json` = what they agreed to.
  `
  DROP TABLE agent_switches;
  CREATE TABLE agent_switches (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    used INTEGER NOT NULL,
    no INTEGER NOT NULL,
    next_json TEXT
  );
  `,
  // The agents its main agent only waits for now, by name.
  `ALTER TABLE threads ADD COLUMN waits_json TEXT;`,
  nameAgents,
  // Another folder with the same repo that is set up: `.env`, packages and the launch file come from there too.
  `ALTER TABLE projects ADD COLUMN setup_from TEXT;`,
  // What was said, the newest first: searching it reads no command and no file of all chats.
  `CREATE INDEX items_said ON items(created_at) WHERE type IN ('user_message', 'assistant_message') AND parent_item_id IS NULL;`,
  // The user wants this chat to go on after the limit, also when that is switched off for all.
  `ALTER TABLE runs ADD COLUMN goes_on INTEGER NOT NULL DEFAULT 0;`,
  // The agents, plans or changed files of a long chat, and the calls of one tool, without reading all of it.
  `CREATE INDEX items_type ON items(thread_id, type, position);
   CREATE INDEX items_tool ON items(thread_id, json_extract(payload_json, '$.tool')) WHERE type = 'tool_call';`,
  // Workflows of the repos beside a project: its submodules ("sub:<path>") and the repo linked to it ("link:<folder>"). "" = its own.
  `ALTER TABLE workflow_runs ADD COLUMN repo TEXT NOT NULL DEFAULT '';
   CREATE INDEX workflow_runs_repo ON workflow_runs(project_id, repo, created_at);
   CREATE TABLE workflow_auto_new (
     project_id TEXT NOT NULL REFERENCES projects(id),
     repo TEXT NOT NULL DEFAULT '',
     file TEXT NOT NULL,
     PRIMARY KEY (project_id, repo, file)
   );
   INSERT INTO workflow_auto_new (project_id, file) SELECT project_id, file FROM workflow_auto;
   DROP TABLE workflow_auto;
   ALTER TABLE workflow_auto_new RENAME TO workflow_auto;`,
  // The environments the user picked for a run; null = those of the branch's folder.
  `ALTER TABLE workflow_runs ADD COLUMN envs_json TEXT;`,
];

/** Those of a time when agents had no names, or first names that said nothing. */
const SAID_NOTHING = /^(Maya|Leo|Nora|Omar|Ivy|Sami|Zara|Finn|Lina|Hugo|Aisha|Theo|Mila|Idris|Ruby|Kai|Elena|Bilal|Juno|Oscar|Sana|Felix|Tara|Yusuf|Clara|Jonas|Hana|Marco|Layla|Rafi|Stella|Adam|Vera|Tariq|Nina|Otis|Yara|Emil|Dina|Silas)( \d+)?$/;

/** All agents are named after their work, each time they went on with the same name. */
function nameAgents(db: DatabaseSync): void {
  const rows = db.prepare("SELECT id, thread_id AS chat, json_extract(payload_json, '$.agentId') AS agent, json_extract(payload_json, '$.who') AS who, json_extract(payload_json, '$.task') AS task FROM items WHERE type = 'subagent' AND json_valid(payload_json) ORDER BY thread_id, position").all() as { id: string; chat: string; agent: string | null; who: string | null; task: string | null }[];
  const isGood = (who: string | null): who is string => who !== null && !SAID_NOTHING.test(who);
  const taken = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  const keyOf = (r: (typeof rows)[number]) => `${r.chat}\n${r.agent ?? r.id}`;
  for (const r of rows) {
    const mine = taken.get(r.chat) ?? new Set();
    taken.set(r.chat, mine);
    if (!isGood(r.who)) continue;
    mine.add(r.who);
    names.set(keyOf(r), r.who);
  }
  const save = db.prepare("UPDATE items SET payload_json = json_set(payload_json, '$.who', ?) WHERE id = ?");
  for (const r of rows) {
    if (isGood(r.who)) continue;
    let name = names.get(keyOf(r));
    if (name === undefined) {
      const { who } = nameFromWork(String(r.task ?? ""));
      if (who === "") continue;
      name = freeName(who, taken.get(r.chat)!);
      taken.get(r.chat)!.add(name);
      names.set(keyOf(r), name);
    }
    save.run(name, r.id);
  }
}

/** What this app writes. */
export const schemaVersion = migrations.length;

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/** Apply every migration above the DB's `user_version`, each in its own transaction. Returns the new version. */
export function migrate(db: DatabaseSync, list: readonly Step[] = migrations): number {
  const current = userVersion(db);
  if (current > list.length) {
    // Detail for the log; the thrown text is for the user.
    console.error(`database user_version ${current} > known migrations ${list.length}`);
    throw new AppError(
      "conflict",
      "Your data was saved by a newer Z7 Code. Update the app, or use another data folder.",
    );
  }
  for (let i = current; i < list.length; i++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const step = list[i]!;
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return userVersion(db);
}
