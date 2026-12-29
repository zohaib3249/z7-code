import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClusterRow, RemoteFile } from "../../../../shared/servers.ts";
import { fromSaved, keyAt, offeredAt, usualKey, agentsText, clusterHref, crumbs, fieldsOf, filesShown, filled, inFolder, longText, memoryText, parentOf, podLine, portText, readFolded, readPlace, readTabs, readThing, rightsText, rowsShown, serverHref, thingText, withoutTab, withTab } from "./view.ts";

const file = (name: string, more: Partial<RemoteFile> = {}): RemoteFile => ({ name, kind: "file", to: null, size: 1, at: 1, mode: 0o644, owner: "a", group: "a", ...more });
const row = (name: string, more: Partial<ClusterRow> = {}): ClusterRow => ({ type: "pod", name, namespace: "shop", state: "Running", tone: "good", cells: [], at: null, labels: {}, node: null, cpu: null, memory: null, ...more });

test("addresses can be read back, also of a cluster with slashes and colons in its name", () => {
  const context = "arn:aws:eks:eu-central-1:111122223333:cluster/shop";
  const href = clusterHref(context, { ns: "shop", kind: "pods", open: thingText({ type: "pod", namespace: "shop", name: "web-1" }) });
  const [path, query] = href.split("?") as [string, string];
  assert.deepEqual(readPlace(path.split("/").slice(2).map(decodeURIComponent)), { at: "cluster", context });
  assert.deepEqual(readThing(new URLSearchParams(query).get("open")), { type: "pod", namespace: "shop", name: "web-1" });
  assert.deepEqual(readThing(thingText({ type: "node", namespace: null, name: "ip-10" })), { type: "node", namespace: null, name: "ip-10" });
  assert.equal(readThing("pod/shop/"), null);
  assert.equal(serverHref("a b", { tab: "overview" }), "/servers/on/a%20b");
  assert.deepEqual(readPlace(["elsewhere"]), { at: "none" });
});

test("folders: up, into, and the way there", () => {
  assert.equal(parentOf("/var/www"), "/var");
  assert.equal(parentOf("/var"), "/");
  assert.equal(inFolder("/", "etc"), "/etc");
  assert.deepEqual(crumbs("/var/www").map((c) => c.path), ["/", "/var", "/var/www"]);
  assert.equal(rightsText(0o754), "rwxr-xr--");
});

test("files: folders first in every order, hidden ones only when asked for", () => {
  const all = [file("b10"), file("b2", { size: 9 }), file(".env"), file("z", { kind: "folder" }), file("link", { kind: "link", to: "folder" })];
  const how = { find: "", hidden: false, by: "name", down: false } as const;
  assert.deepEqual(filesShown(all, how).map((f) => f.name), ["link", "z", "b2", "b10"]);
  assert.deepEqual(filesShown(all, { ...how, by: "size", down: true }).map((f) => f.name), ["link", "z", "b2", "b10"]);
  assert.deepEqual(filesShown(all, { ...how, find: ".e" }).map((f) => f.name), [".env"]);
});

test("a field of a command is one word, whatever is typed", () => {
  const c = "systemctl status {{service}} && echo {{ service }} {{How many}}";
  assert.deepEqual(fieldsOf(c), ["service", "How many"]);
  assert.equal(filled(c, { service: "web", "How many": "1; rm -rf ~" }), "systemctl status web && echo web '1; rm -rf ~'");
  assert.equal(filled("echo {{a}}", { a: "it's" }), "echo 'it'\\''s'");
  assert.equal(filled("echo {{a}}", { a: "" }), "echo ''");
});

test("times and sizes in words", () => {
  assert.equal(longText(3726184), "43 days");
  assert.equal(longText(90_000), "1 day 1 h");
  assert.equal(longText(3_720), "1 h 2 min");
  assert.equal(memoryText(8130420 * 1024), "7.8 GB");
  assert.equal(memoryText(128 * 1024 ** 2), "128 MB");
  assert.equal(agentsText({ may: "look", namespaces: null, threadId: null, chat: null, until: new Date(60_000 * 30).toISOString() }, 0), "Agents: only look, 30 min left");
});

test("open clusters: each once, and closing one goes to its neighbour", () => {
  const [a, b] = [{ context: "x", namespace: null }, { context: "x", namespace: "shop" }];
  assert.deepEqual(withTab(withTab([a], b), a), [a, b]);
  assert.deepEqual(withoutTab([a, b], b), { tabs: [a], next: a });
  assert.deepEqual(withoutTab([a], a), { tabs: [], next: null });
  assert.deepEqual(readTabs(JSON.stringify([a, { context: 1 }, null])), [a]);
  assert.deepEqual(readTabs("{oops"), []);
});

test("rows are found by words, label, state and node", () => {
  const all = [row("web-1", { labels: { app: "web" }, node: "n1" }), row("job-1", { state: "Failed", labels: { app: "job" } })];
  const how = { find: "", state: "", node: "" };
  assert.deepEqual(rowsShown(all, { ...how, find: "app=web" }).map((r) => r.name), ["web-1"]);
  assert.deepEqual(rowsShown(all, { ...how, find: "shop fail" }).map((r) => r.name), ["job-1"]);
  assert.deepEqual(rowsShown(all, { ...how, node: "n1" }).map((r) => r.name), ["web-1"]);
});

test("a line of a pod's log: which pod and the time, short", () => {
  const time = new Date("2026-01-02T03:04:05.678Z").toLocaleTimeString("en-GB");
  assert.equal(podLine("[pod/web-1/app] 2026-01-02T03:04:05.678Z hello  there"), `web-1  ${time}  hello  there`);
  assert.equal(podLine("2026-01-02T03:04:05.678Z hello"), `${time}  hello`);
  assert.equal(podLine("[error] no time"), "[error] no time");
});

test("the list remembers what is folded up, and ports are said shortly", () => {
  assert.deepEqual(readFolded(null), []);
  assert.deepEqual(readFolded('["Docker", 3]'), ["Docker"]);
  assert.deepEqual(readFolded("{"), []);
  assert.deepEqual(readPlace(["docker"]), { at: "docker" });
  assert.deepEqual([{ here: 8080, inside: 80 }, { here: 3000, inside: 3000 }, { here: null, inside: 443 }].map(portText), ["8080 → 80", "3000", "443 inside"]);
});

test("saved commands beside a terminal: those for everywhere and those for this place", () => {
  const c = (id: string, servers: string[] | null) => ({ id, name: id, command: "df", servers });
  assert.deepEqual(offeredAt([c("all", null), c("one", ["s1"]), c("docker", ["docker:here"])], "docker:here").map((x) => x.id), ["all", "docker"]);
});

const key = (path: string, used: string[] = []) => ({ path, name: path.split("/").at(-1)!, note: null, used });
const keys = [key("~/keys/shop.pem", ["Shop"]), key("~/.ssh/id_rsa")];

test("a new server has the usual key chosen", () => {
  assert.equal(usualKey(keys), "~/.ssh/id_rsa");
  assert.equal(usualKey(keys.slice(0, 1)), "~/keys/shop.pem");
  assert.equal(usualKey([]), null);
  assert.equal(keyAt(keys, "/Users/me/keys/shop.pem"), keys[0]);
  assert.equal(keyAt(keys, "/Users/me/other/keys/shop.pem"), undefined);
  assert.equal(keyAt(keys, null), undefined);
});

test("a new server is filled in from the settings of ssh", () => {
  const host = { name: "shop", host: "203.0.113.5", port: 2222, user: "ubuntu", key: "~/keys/shop.pem", special: false };
  assert.deepEqual(fromSaved(host, keys), { name: "shop", host: "203.0.113.5", port: 2222, user: "ubuntu", signIn: "key", key: "~/keys/shop.pem" });
  // Near ones get a key, so they are found again at another address.
  assert.equal(fromSaved({ ...host, host: "192.168.1.9", key: null }, keys).key, "~/.ssh/id_rsa");
  for (const h of [{ ...host, special: true }, { ...host, user: "" }, { ...host, key: null }]) assert.deepEqual(fromSaved(h, keys), { name: "shop", host: "shop", port: 22, user: "", signIn: "computer", key: null });
});
