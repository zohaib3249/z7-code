import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What a made-up Debian server answers with. `bin` goes first in PATH there, `root` has its /proc. Services and containers can be stopped and started. */
export function fakeLinux(folder: string, { password = "admin-secret" } = {}): { env: string; password: string; bin: string } {
  const [bin, root, state] = ["bin", "root", "state"].map((n) => join(folder, n)) as [string, string, string];
  for (const d of [bin, state, join(root, "proc/net"), join(root, "etc")]) mkdirSync(d, { recursive: true });
  const put = (name: string, text: string) => writeFileSync(join(root, name), text);
  const box = (c: string) => c.repeat(64);
  put("etc/os-release", 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nID=debian\n');
  put("proc/uptime", "3726184.52 14200000.10\n");
  put("proc/loadavg", "0.84 0.61 0.55 2/412 91234\n");
  put("proc/cpuinfo", Array.from({ length: 4 }, (_, i) => `processor\t: ${i}\n`).join(""));
  put("proc/stat", "cpu  8000 0 2000 30000 500 0 100 0 0 0\n");
  put("proc/meminfo", "MemTotal:        8130420 kB\nMemFree:          412000 kB\nMemAvailable:    3252168 kB\nBuffers:          120000 kB\nCached:          2400000 kB\nSwapTotal:       2097148 kB\nSwapFree:        1835004 kB\n");

  const units: [string, "active" | "inactive" | "failed", string, string, string][] = [
    ["cron.service", "active", "running", "Regular background program processing daemon", "enabled"],
    ["dbus.service", "active", "running", "D-Bus System Message Bus", "static"],
    ["docker.service", "active", "running", "Docker Application Container Engine", "enabled"],
    ["getty@tty1.service", "active", "running", "Getty on tty1", "enabled"],
    ["mail-queue.service", "failed", "failed", "Sends the mails of the shop", "enabled"],
    ["nginx.service", "active", "running", "A high performance web server and a reverse proxy server", "enabled"],
    ["postgresql@17-main.service", "active", "running", "PostgreSQL Cluster 17-main", "enabled-runtime"],
    ["redis-server.service", "active", "running", "Advanced key-value store", "enabled"],
    ["shop-api.service", "active", "running", "Shop API", "enabled"],
    ["shop-worker.service", "active", "running", "Shop background jobs", "disabled"],
    ["ssh.service", "active", "running", "OpenBSD Secure Shell server", "enabled"],
    ["systemd-journald.service", "active", "running", "Journal Service", "static"],
    ["systemd-networkd.service", "active", "running", "Network Configuration", "enabled"],
    ["apache2.service", "inactive", "dead", "The Apache HTTP Server", "disabled"],
  ];
  for (const [name, active, sub, about, file] of units) {
    writeFileSync(join(state, name), `${active} ${sub}\n`);
    writeFileSync(join(state, `${name}.about`), `${about}\n`);
    writeFileSync(join(state, `${name}.boot`), `${file}\n`);
  }
  const ps: [number, number, string, number, number, number, string, string][] = [
    [1, 0, "root", 0, 13_000, 3_726_184, "0::/init.scope", "/sbin/init"],
    [2, 0, "root", 0, 0, 3_726_184, "0::/", "[kthreadd]"],
    [412, 1, "root", 0, 24_000, 3_726_180, "0::/system.slice/systemd-journald.service", "/usr/lib/systemd/systemd-journald"],
    [640, 1, "root", 0, 9_200, 3_726_170, "0::/system.slice/ssh.service", "sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups"],
    [655, 1, "root", 0.3, 92_000, 3_726_168, "0::/system.slice/docker.service", "/usr/bin/dockerd -H fd://"],
    [700, 1, "root", 0, 12_400, 260_000, "0::/system.slice/nginx.service", "nginx: master process /usr/sbin/nginx -g daemon on; master_process on;"],
    [701, 700, "www-data", 1.2, 22_100, 260_000, "0::/system.slice/nginx.service", "nginx: worker process"],
    [702, 700, "www-data", 0.9, 21_800, 260_000, "0::/system.slice/nginx.service", "nginx: worker process"],
    [810, 1, "postgres", 0.4, 180_000, 3_600_000, "0::/system.slice/system-postgresql.slice/postgresql@17-main.service", "/usr/lib/postgresql/17/bin/postgres -D /var/lib/postgresql/17/main"],
    [811, 810, "postgres", 2.8, 410_000, 86_400, "0::/system.slice/system-postgresql.slice/postgresql@17-main.service", "postgres: 17/main: shop shop 127.0.0.1(51220) idle"],
    [900, 1, "redis", 0.6, 48_000, 3_600_000, "0::/system.slice/redis-server.service", "/usr/bin/redis-server 127.0.0.1:6379"],
    [1204, 1, "shop", 34.5, 612_000, 90_100, "0::/system.slice/shop-api.service", "/usr/bin/node /srv/shop/api/server.js --port=8080"],
    [1310, 1, "shop", 11.2, 298_000, 90_050, "0::/system.slice/shop-worker.service", "/usr/bin/python3 /srv/shop/worker/main.py --token=abc123def456"],
    [1500, 655, "472", 1.1, 156_000, 260_100, `0::/system.slice/docker-${box("a")}.scope`, "grafana server --homepath=/usr/share/grafana"],
    [1600, 655, "root", 0.8, 204_000, 260_100, `0::/system.slice/docker-${box("b")}.scope`, "/bin/meilisearch"],
    [4001, 1, "deploy", 0, 5_100, 7_200, "0::/user.slice/user-1000.slice/session-41.scope", "tail -f /srv/shop/api/debug.log"],
  ];
  writeFileSync(join(state, "ps"), ps.map(([pid, parent, user, cpu, rss, s, group, args]) => `${String(pid).padStart(7)} ${String(parent).padStart(7)} ${user.padEnd(32)} ${cpu.toFixed(1).padStart(4)} ${rss} ${s} ${group.padEnd(100)} ${args}`).join("\n") + "\n");
  // Only the administrator sees whose the others are.
  const heard: [string, string, string, string, number][] = [["tcp", "LISTEN", "0.0.0.0:22", "sshd", 640], ["tcp", "LISTEN", "[::]:22", "sshd", 640], ["tcp", "LISTEN", "0.0.0.0:80", "nginx", 700], ["tcp", "LISTEN", "0.0.0.0:443", "nginx", 700], ["tcp", "LISTEN", "127.0.0.1:5432", "postgres", 810], ["tcp", "LISTEN", "127.0.0.1:6379", "redis-server", 900], ["tcp", "LISTEN", "*:8080", "node", 1204], ["tcp", "LISTEN", "0.0.0.0:3000", "docker-proxy", 1490], ["tcp", "LISTEN", "127.0.0.1:7700", "docker-proxy", 1491], ["udp", "UNCONN", "127.0.0.53%lo:53", "systemd-resolve", 380]];
  const ss = (names: boolean) => `Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process\n${heard.map(([p, s, a, n, pid]) => `${p}   ${s} 0      511    ${a}        0.0.0.0:*    ${names ? `users:(("${n}",pid=${pid},fd=6),("${n}",pid=${pid + 1},fd=6))` : ""}`).join("\n")}\n`;
  writeFileSync(join(state, "ss"), ss(false));
  writeFileSync(join(state, "ss-all"), ss(true));

  const program = (name: string, text: string) => writeFileSync(join(bin, name), `#!/bin/sh\nS='${state}'\n${text}\n`, { mode: 0o755 });
  program("uname", 'case "$1" in -sr) echo "Linux 6.12.48-cloud-amd64";; -n) echo web-1;; *) echo Linux;; esac');
  program("df", "printf 'Filesystem     1024-blocks     Used Available Capacity Mounted on\\nudev               4040000        0   4040000       0%% /dev\\ntmpfs               813044     1200    811844       1%% /run\\n/dev/nvme0n1p1    40470732 24282439  14450293      63%% /\\n/dev/nvme0n1p15     126678    12000    114678      10%% /boot/efi\\n/dev/nvme1n1     102687672 91391000  11296672      89%% /srv/backups and more\\n'");
  // It lies about its own processes: the real `ps` answers for those that are really there.
  program("ps", 'case "$*" in *pid=,ppid=*) cat "$S/ps";; *"-p "*) case "$*" in *etimes=*) echo 90100;; *) echo "    PID COMMAND"; tail -n 1 "$S/ps";; esac;; *) /bin/ps "$@";; esac');
  // `sudo` that wants a password: with -S it reads one line.
  program("sudo", `while :; do case "$1" in -n) exit 1;; -S) W=1; shift;; -k) shift;; -p) shift 2;; *) break;; esac; done
IFS= read -r P; [ "$P" = '${password}' ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
Z7_ADMIN=1 exec "$@"`);
  program("ss", 'cat "$S/ss-all"');
  program("systemctl", `one() { eval "L=\\\${$#}"; echo "$L"; }
case "$1" in
list-units) for f in "$S"/*.service; do n=\${f##*/}; read -r a s < "$f"; [ "$a" = failed ] && printf '● '; echo "$n loaded $a $s $(cat "$f.about")"; done;;
list-unit-files) for f in "$S"/*.service; do n=\${f##*/}; echo "$n $(cat "$f.boot") enabled"; done;;
status) n=$(one "$@"); read -r a s < "$S/$n"; echo "● $n - $(cat "$S/$n.about")"; echo "     Loaded: loaded (/usr/lib/systemd/system/$n; $(cat "$S/$n.boot"))"; echo "     Active: $a ($s) since Sun 2026-12-27 08:15:02 UTC"; echo; echo "Dec 28 09:12:44 web-1 ${"${n%.service}"}[700]: listening";;
show) echo "Restart=always"; echo "NRestarts=0";;
start|stop|restart|enable|disable) n=$(one "$@"); [ "$Z7_ADMIN" = 1 ] || { echo "Failed to $1 $n: Interactive authentication required." >&2; exit 1; }
  [ -f "$S/$n" ] || { echo "Failed to $1 $n: Unit $n not found." >&2; exit 5; }
  case "$1" in stop) echo "inactive dead" > "$S/$n";; start|restart) echo "active running" > "$S/$n";; enable) echo enabled > "$S/$n.boot";; disable) echo disabled > "$S/$n.boot";; esac;;
esac`);
  program("docker", `FAKE_DOCKER="$S/docker.json" exec '${process.execPath}' '${join(import.meta.dirname, "docker/docker")}' "$@"`);
  program("journalctl", 'i=1; while [ $i -le 20 ]; do echo "Dec 28 09:12:$((i+10)) web-1 shop-api[1204]: GET /orders/$i 200 12ms"; i=$((i+1)); done; case "$*" in *--follow*) while :; do sleep 2; echo "Dec 28 09:13:00 web-1 shop-api[1204]: GET /health 200 1ms"; done;; esac');
  return { env: `SetEnv PATH="${bin}:/usr/bin:/bin:/usr/sbin:/sbin" Z7_ROOT="${root}"`, password, bin };
}
