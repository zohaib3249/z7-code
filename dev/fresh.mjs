// Builds the made-up world: repos with branches, pull requests, accounts, and the app set up for them.
// What is in it stands in world/: `owner/name/` is a repo, `owner/name@branch/` what a branch has different, `branches.json` branches without a pull request.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const WORLD = join(import.meta.dirname, "world");
/** On this computer from the start; all others are on GitHub only. */
export const HERE = ["acme/web-app", "acme/api-server", "Example-Science-Lab/demo-rewards", "acme/team-skills"];
const PEOPLE = { "sam-acme": "Sam", "sam-science": "Sam", "priya-s": "Priya S", "omar-r": "Omar" };
const HOUR = 3_600_000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();

function git(cwd, args, { by = "sam-acme", hours = 1 } = {}) {
  const who = { NAME: PEOPLE[by] ?? by, EMAIL: `${by}@example.com`, DATE: ago(hours) };
  const people = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((r) => Object.entries(who).map(([k, v]) => [`GIT_${r}_${k}`, v])));
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", ...people }, stdio: ["ignore", "pipe", "pipe"] });
}

const folders = (at) => readdirSync(at).filter((n) => statSync(join(at, n)).isDirectory());

/** Puts the files of a branch over the ones of main. `x.append` = lines at the end of x, `x.replace` = its first line becomes its second. */
function lay(from, to) {
  for (const path of readdirSync(from, { recursive: true }).filter((p) => statSync(join(from, p)).isFile())) {
    const text = readFileSync(join(from, path), "utf8");
    const target = join(to, path.replace(/\.(append|replace)$/, ""));
    mkdirSync(dirname(target), { recursive: true });
    if (path.endsWith(".append")) appendFileSync(target, text);
    else if (path.endsWith(".replace")) {
      const [before, after] = text.split("\n");
      const old = readFileSync(target, "utf8");
      if (!old.includes(before)) throw new Error(`${path}: "${before}" is not in the file on main.`);
      writeFileSync(target, old.replace(before, () => after));
    } else writeFileSync(target, text);
  }
}

/** Commits of a branch, one after the other. */
function commitAll(src, commits, who) {
  for (const { message, files } of commits) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(src, path)), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    git(src, ["add", "-A"]);
    git(src, ["commit", "-q", "-m", message], who);
  }
}
/** What was pushed to the branch of a pull request before its last commit: `sent` in pulls.json. Commits that were replaced stay under refs/old, as GitHub keeps them. */
export function sendEarlier(src, { number, author, sent = [] }) {
  const pushes = [];
  for (const { hoursAgo, lost, replaces, commits = [] } of sent) {
    if (replaces) git(src, ["reset", "-q", "--hard", "main"]);
    commitAll(src, commits, { by: author, hours: hoursAgo + 0.2 });
    // GitHub forgot this one.
    const after = lost ? `${number}`.padEnd(40, "0") : git(src, ["rev-parse", "HEAD"]).trim();
    if (!lost) git(src, ["update-ref", `refs/old/${number}/${pushes.length}`, after]);
    pushes.push({ at: ago(hoursAgo), by: author, before: pushes.at(-1)?.after ?? null, after, forced: replaces ?? false });
  }
  return pushes;
}

export function buildWorld(at) {
  const branches = JSON.parse(readFileSync(join(WORLD, "branches.json"), "utf8"));
  const sent = {};
  const pulls = JSON.parse(readFileSync(join(WORLD, "pulls.json"), "utf8"));
  const home = join(at, "home");
  const hub = join(at, "hub/github.com");
  const work = join(home, "Work");
  mkdirSync(work, { recursive: true });
  // A push that an agent types by hand ends at the made-up GitHub too, never at the real one.
  writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = Sam\n\temail = sam@example.com\n[init]\n\tdefaultBranch = main\n[url "http://127.0.0.1:4395/github.com/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n\tinsteadOf = ssh://git@github.com/\n`);

  const found = folders(WORLD).flatMap((owner) => folders(join(WORLD, owner)).map((name) => `${owner}/${name}`));
  // The skills repo comes last: it names the commit of each repo that its pages are from.
  const repos = found.filter((n) => !n.includes("@")).sort((a, b) => Number(a.endsWith("/team-skills")) - Number(b.endsWith("/team-skills")));
  const first = {};
  const pushed = {};
  for (const repo of repos) {
    const src = join(at, "making");
    rmSync(src, { recursive: true, force: true });
    cpSync(join(WORLD, repo), src, { recursive: true });
    if (repo.endsWith("/team-skills")) for (const [name, commit] of Object.entries(first)) {
      const yml = join(src, "repos", name, "repo.yml");
      if (existsSync(yml)) writeFileSync(yml, readFileSync(yml, "utf8").replace(/(read_from: .*commit: )\w+/, `$1"${commit}"`));
    }
    git(src, ["init", "-q", "-b", "main"]);
    git(src, ["add", "-A"]);
    git(src, ["commit", "-q", "-m", "First version"], { hours: 24 * 30 });
    first[repo.split("/")[1]] = git(src, ["rev-parse", "--short=7", "HEAD"]).trim();
    for (const p of pulls.filter((x) => `${x.owner}/${x.name}` === repo && x.state === "merged")) git(src, ["commit", "-q", "--allow-empty", "-m", `${p.title} (#${p.number})`], { by: p.author, hours: p.hoursAgo });
    pushed[repo] = ago(repo.startsWith("acme/old") ? 24 * 400 : HERE.includes(repo) ? 5 : 24 * 12);
    for (const full of found.filter((n) => n.startsWith(`${repo}@`))) {
      const branch = full.split("@")[1];
      const pull = pulls.find((p) => `${p.owner}/${p.name}` === repo && p.branch === branch);
      git(src, ["checkout", "-q", "-b", branch, "main"]);
      if (pull?.sent) sent[pull.number] = sendEarlier(src, pull);
      lay(join(WORLD, full), src);
      git(src, ["add", "-A"]);
      git(src, ["commit", "-q", "-m", pull?.title ?? branch], { by: pull?.author, hours: (pull?.hoursAgo ?? 1) + 0.5 });
      git(src, ["checkout", "-q", "main"]);
    }
    const more = branches.filter((b) => b.repo === repo);
    const add = (at, { branch, by, hoursAgo, commits }) => {
      git(at, ["checkout", "-q", "-b", branch, "main"]);
      commitAll(at, commits, { by, hours: hoursAgo });
      git(at, ["checkout", "-q", "main"]);
    };
    for (const b of more) if (!b.here) add(src, b);
    const bare = join(hub, `${repo}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    git(at, ["clone", "-q", "--bare", src, bare]);
    git(bare, ["config", "uploadpack.allowFilter", "true"]);
    git(bare, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    git(bare, ["fetch", "-q", "origin", "+refs/old/*:refs/old/*"]);
    git(bare, ["remote", "remove", "origin"]);
    // The branch of somebody's own copy is not among ours.
    for (const p of pulls.filter((x) => `${x.owner}/${x.name}` === repo && x.state !== "merged")) {
      git(bare, ["update-ref", `refs/pull/${p.number}/head`, `refs/heads/${p.branch}`]);
      if (p.fork) git(bare, ["update-ref", "-d", `refs/heads/${p.branch}`]);
    }
    if (HERE.includes(repo)) {
      const here = join(work, repo.split("/")[1]);
      git(at, ["clone", "-q", bare, here]);
      git(here, ["remote", "set-url", "origin", `https://github.com/${repo}.git`]);
      for (const b of more) if (b.here) add(here, b);
    }
    rmSync(src, { recursive: true, force: true });
  }

  const mine = (owners) => repos.filter((r) => owners.includes(r.split("/")[0])).map((r) => ({ owner: r.split("/")[0], name: r.split("/")[1], private: true, archived: r === "acme/old-site", pushedAt: pushed[r] }));
  let id = 1000;
  const said = (list = [], more = () => ({})) =>
    list.map(({ by, hoursAgo, ...c }) => ({ id: ++id, user: { login: by, type: by.endsWith("[bot]") ? "Bot" : "User" }, created_at: ago(hoursAgo), updated_at: ago(hoursAgo), html_url: `https://github.com/c/${id}`, ...c, ...more(c) }));
  const world = {
    talks: JSON.parse(readFileSync(join(WORLD, "talks.json"), "utf8")).map(({ hoursAgo, comments, ...t }) => ({ ...t, createdAt: ago(hoursAgo), updatedAt: ago(comments.at(-1)?.hoursAgo ?? hoursAgo), comments: said(comments) })),
    /** Merging, pushing and the changes of a pull request are read from the git part. */
    real: true,
    accounts: [
      { login: "sam-acme", active: true, repos: mine(["acme"]) },
      { login: "sam-science", active: false, repos: mine(["Example-Science-Lab", "sam-science"]) },
    ],
    login: { name: "sam-third", after: 9000, repos: [{ owner: "sam-third", name: "garden", pushedAt: ago(500) }] },
    pulls: pulls.map(({ hoursAgo, comments, lines, sent: _, openedHoursAgo = hoursAgo, ...p }) => ({
      base: "main",
      state: "open",
      ...p,
      createdAt: ago(openedHoursAgo),
      updatedAt: ago(hoursAgo),
      ...(sent[p.number] ? { pushes: sent[p.number] } : {}),
      ...(p.state === "merged" ? { mergedAt: ago(hoursAgo) } : {}),
      comments: said(comments),
      lines: said(lines, () => ({ side: "RIGHT", diff_hunk: "@@ -0,0 +1,11 @@" })),
    })),
    lastId: id,
  };
  writeFileSync(join(at, "gh.json"), JSON.stringify(world, null, 1));
}
