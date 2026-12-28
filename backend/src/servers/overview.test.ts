import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readOverview, readPorts } from "./overview.ts";

const M = "@@mark@@";
const said = (parts: Record<string, string>) => Object.entries({ me: "500 password", ...parts, end: "" }).map(([k, v]) => `\n${M} ${k}\n${v}`).join("\n");
const read = (parts: Record<string, string>) => readOverview(said(parts), M)!;
const id = "a1".repeat(32);

/** Written down from the programs of each, with made-up names. */
const UBUNTU = {
  os: 'PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\n',
  kernel: "Linux 6.8.0-90-generic\nweb-1\n",
  up: "93784.11 180000.00\n",
  load: "0.52 0.40 0.31 1/300 4242\n2\n",
  cpu: "cpu  1000 0 500 8000 100 0 0 0 0 0\ncpu  1030 0 510 8055 105 0 0 0 0 0\n",
  memory: "MemTotal:        4000000 kB\nMemFree:          200000 kB\nMemAvailable:    1000000 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n",
  disks: "Filesystem     1024-blocks    Used Available Capacity Mounted on\ntmpfs 400000 1000 399000 1% /run\n/dev/root 20000000 5000000 15000000 25% /\n/dev/loop3 100 100 0 100% /snap/core/1\n/dev/sda15 100 10 90 10% /boot/efi\n10.0.0.9:/share 1000 500 500 50% /mnt/a b\n/dev/root 20000000 5000000 15000000 25% /var/other\n",
  ps: [
    "      1       0 root                              0.0 12000 93784 0::/init.scope /sbin/init",
    "      9       2 root                              0.0     0 93784 0::/ [kworker/0:1-events]",
    "    300       1 root                              0.0  8000 93700 0::/system.slice/ssh.service sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups",
    "    480     300 root                              0.0  9000    12 0::/system.slice/ssh.service sshd: ann [priv]",
    "    490     480 ann                               0.0  7000    12 0::/user.slice/user-1000.slice/session-3.scope sshd: ann@notty",
    "    500     490 ann                               0.0  1500     1 0::/user.slice/user-1000.slice/session-3.scope sh",
    "    501     500 ann                               0.0  4000     0 0::/user.slice/user-1000.slice/session-3.scope ps -ewwo pid=",
    "    700       1 www-data                         12.5 60000  5000 0::/system.slice/web app.service bad line",
    "    701       1 www-data                         12.5 60000  5000 0::/system.slice/web.service /usr/bin/node /srv/web/server.js --db-password=hunter2secret",
    "    702     701 www-data                          1.5 20000  5000 0::/system.slice/web.service /usr/bin/node /srv/web/child.js",
    `    800       1 root                              3.0 90000  5000 0::/system.slice/docker-${id}.scope redis-server *:6379`,
    "    900       1 ann                               0.1  1000  5000 0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope vim",
  ].join("\n"),
  units: "ssh.service loaded active running OpenBSD Secure Shell server\nweb.service loaded active running The shop; rm -rf / \x1b[31m\n● broken.service loaded failed failed Broken thing\nghost.service not-found inactive dead ghost.service\nonce.service loaded active exited Runs once\nsystemd-logind.service loaded active running User Login Management\n-x.service loaded active running option\n",
  unitfiles: "ssh.service enabled enabled\nweb.service disabled enabled\nbroken.service enabled enabled\nunused.service disabled enabled\ntemplate@.service disabled enabled\nsystemd-logind.service static -\n",
  "containers docker": `${id}\tcache\tredis:8\tUp 2 hours (healthy)\t0.0.0.0:6380->6379/tcp, [::]:6380->6379/tcp\nnothex\tevil\tx\tUp\t\n${"b2".repeat(32)}\t$(reboot)\tx\tUp\t\n${"c3".repeat(32)}\tjob\tshop/job:1\tExited (1) 2 days ago\t\n`,
  "restart docker": `${id} always\n${"c3".repeat(32)} no\n`,
  pm2: `>>>> In-memory PM2 is out-of-date\n${JSON.stringify([{ name: "bot", pm_id: 0, pid: 9000, monit: { cpu: 2, memory: 1000 }, pm2_env: { status: "online", pm_exec_path: "/srv/bot/index.js", restart_time: 3, DB_PASSWORD: "hunter2secret" } }, { name: "bad", pm_id: "0; reboot" }])}`,
  ports: 'ss\nNetid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process\ntcp   LISTEN 0      128          0.0.0.0:22        0.0.0.0:*    users:(("sshd",pid=300,fd=3))\ntcp   LISTEN 0      128             [::]:22           [::]:*    users:(("sshd",pid=300,fd=4))\ntcp   LISTEN 0      511                *:3000             *:*    users:(("node",pid=701,fd=18))\ntcp   LISTEN 0      4096       127.0.0.1:5432      0.0.0.0:*\ntcp   LISTEN 0      4096         0.0.0.0:6380      0.0.0.0:*    users:(("docker-proxy",pid=799,fd=4))\nudp   UNCONN 0      0      127.0.0.53%lo:53        0.0.0.0:*\ntcp LISTEN nonsense\n',
};

describe("what a server says about itself", () => {
  it("reads Ubuntu with systemd, Docker and pm2", () => {
    const { overview: o, admin } = read(UBUNTU);
    assert.equal(admin, "password");
    assert.deepEqual(o.system, { name: "Ubuntu 24.04.3 LTS", kernel: "Linux 6.8.0-90-generic", host: "web-1", up: 93784.11 });
    assert.deepEqual([o.cpus, o.load, o.cpu], [2, [0.52, 0.4, 0.31], 40]);
    assert.deepEqual(o.memory, { total: 4_096_000_000, used: 3_072_000_000, swap: 0, swapUsed: 0 });
    assert.deepEqual(o.disks.map((d) => d.at), ["/", "/mnt/a b"]);
    const app = (name: string) => o.apps.find((a) => a.name === name)!;
    assert.deepEqual([app("web").state, app("web").boot, app("web").cpu, app("web").memory], ["on", false, 14, 80_000 * 1024]);
    assert.ok(!app("web").about.includes("\x1b"));
    assert.equal(app("broken").state, "failed");
    assert.match(app("ssh").warn!, /sign in/);
    assert.ok(app("systemd-logind").plain && app("once").plain && !app("web").plain);
    assert.deepEqual([app("cache").boot, app("cache").cpu, app("job").state], [true, 3, "failed"]);
    assert.deepEqual([app("bot").id, app("bot").words], ["0", "online, started again 3 times"]);
    // Not there, no name, or a name that could do harm.
    assert.deepEqual(o.apps.filter((a) => /ghost|evil|reboot|^-x|bad|template/.test(`${a.name} ${a.id}`)), []);
    assert.ok(!JSON.stringify(o).includes("hunter2secret"));
  });
  it("knows its own way in, and leaves out itself and the kernel", () => {
    const { processes } = read(UBUNTU).overview;
    assert.deepEqual(processes.filter((p) => p.fixed).map((p) => p.pid).sort((a, b) => a - b), [1, 300, 480, 490]);
    assert.ok(!processes.some((p) => [9, 500, 501].includes(p.pid)));
    assert.equal(processes.find((p) => p.pid === 701)!.name, "node server.js");
    assert.deepEqual(processes.find((p) => p.pid === 800)!.app, { kind: "container", id: "cache" });
    assert.equal(processes.find((p) => p.pid === 900)!.app, null);
  });
  it("tells who holds a port and who can reach it", () => {
    const { ports } = read(UBUNTU).overview;
    assert.deepEqual(ports.map((p) => [p.port, p.outside, p.program, p.app?.id ?? null]), [[22, true, "sshd", "ssh.service"], [53, false, null, null], [3000, true, "node", "web.service"], [5432, false, null, null], [6380, true, "docker-proxy", "cache"]]);
  });
  it("reads Alpine: no systemd, a small ps, no ss", () => {
    const { overview: o } = read({
      me: "77 root",
      os: 'NAME="Alpine Linux"\nPRETTY_NAME="Alpine Linux v3.23"\n',
      kernel: "Linux 6.18.1-0-lts\nbox\n",
      load: "0.00 0.01 0.00 1/80 77\n1\n",
      ps: "short\nPID   PPID  USER     RSS  COMMAND\n    1     0 root      760 /sbin/init\n   40     1 nginx     12m nginx: worker process\n   77    30 root      700 sh\n",
      rc: "Runlevel: default\n sshd                          [  started 02:10:11 (0) ]\n nginx                         [  crashed  ]\n crond                         [  stopped  ]\nDynamic Runlevel: hotplugged\n",
      rcboot: "                 sshd |      default\n                nginx |      default\n",
      ports: "proc\ntcp\n  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0 100 0 0 10 0\n   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2 1 0 100 0 0 10 0\n   2: 0100007F:0016 0100007F:C001 01 00000000:00000000 00:00000000 00000000     0        0 3 1 0 100 0 0 10 0\ntcp6\n   0: 00000000000000000000000000000000:0050 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1 0 100 0 0 10 0\nudp\n   0: 00000000:0044 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 5 2 0 0\n",
    });
    assert.deepEqual(o.apps.map((a) => [a.id, a.state, a.boot]), [["sshd", "on", true], ["nginx", "failed", true], ["crond", "off", false]]);
    assert.equal(o.processes.find((p) => p.name === "nginx")!.memory, 12 * 1024 * 1024);
    assert.deepEqual(o.ports.map((p) => [p.proto, p.port, p.outside, p.address]), [["tcp", 22, true, "0.0.0.0"], ["udp", 68, true, "0.0.0.0"], ["tcp", 80, true, "::"], ["tcp", 8080, false, "127.0.0.1"]]);
    assert.deepEqual([o.memory, o.cpu, o.system.up], [null, null, null]);
  });
  it("reads Amazon Linux with podman that is closed to the user", () => {
    const { overview: o } = read({ os: 'NAME="Amazon Linux"\nVERSION="2023"\nPRETTY_NAME="Amazon Linux 2023.9.20261201"\n', "closed podman": "", units: "amazon-ssm-agent.service loaded active running amazon-ssm-agent\nsshd.service loaded active running OpenSSH server daemon\n" });
    assert.equal(o.system.name, "Amazon Linux 2023.9.20261201");
    assert.ok(o.apps.every((a) => a.warn !== null));
    assert.match(o.notes[0]!, /Podman/);
  });
  it("takes nonsense and half an answer without falling over", () => {
    assert.equal(readOverview("", M), null);
    assert.equal(readOverview("Welcome!\nThis is no shell", M), null);
    for (const key of Object.keys(UBUNTU)) assert.ok(read({ ...UBUNTU, [key]: "\0\x1b[2J [{ : ; \t\t\t } \n".repeat(20) }), key);
    const half = said(UBUNTU).slice(0, 2_500);
    assert.match(readOverview(half, M)!.overview.notes.join(" "), /stopped answering/);
    // A text on the server can't pose as another part without the mark.
    assert.equal(read({ units: "x.service loaded active running a\n@@other@@ me\n1 root\n" }).admin, "password");
    assert.deepEqual(readPorts("", [], []), []);
  });
});
