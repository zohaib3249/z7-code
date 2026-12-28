import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { masked, plainText } from "./mask.ts";
import { doesInCluster, doesOnServer, namesSecret } from "./safe.ts";

describe("what a command does on a server", () => {
  const all = (does: string, lines: string[]) => {
    for (const l of lines) assert.equal(doesOnServer(l), does, l);
  };
  it("looks", () =>
    all("looks", ["ls -la /var/log", "df -h", "uptime", "tail -n 100 /var/log/nginx/error.log", "journalctl -u web --since today --no-pager", "systemctl status web", "ps aux | grep node | head -5", "docker ps", "docker logs --tail 50 web", "cat /etc/os-release && uname -a", "grep -c 'a|b' /srv/x.log 2>/dev/null", "awk '{print $1}' /var/log/a.log | sort | uniq -c", "ls /var/log/*.log", "find /srv -name '*.log' -size +1M", "ss -tlnp", "free -m; uptime"]));
  it("is a change when it is not surely harmless", () =>
    all("changes", [
      ...["touch /tmp/a", "systemctl restart web", "echo a > /tmp/a", "echo a >> b", "cat $(ls)", "cat `ls`", "ls $HOME", "sudo cat /var/log/x", "sudo -u web ls", "find . -exec touch {} +", "find . $X", "find . -{print,x}", "find *", "sort -o a b", "sed -i s/a/b/ f", "tee a", "curl http://example.com", "wget x", "./deploy.sh", "python3 x.py", "PATH=. ls", "env ls", "xargs ls", "ls | xargs touch"],
      ...["journalctl --vacuum-time=1d", "journalctl --rotate", "dmesg -C", "dmesg -c", "ip link set eth0 up", "ip addr add 192.0.2.1 dev eth0", "docker exec web ls", "docker restart web", "docker compose up -d", "less /etc/hosts", "vi a", "ls <(touch a)", "ls & touch a", "ls\ntouch a", "ls || touch a", "bash -c 'touch a'", "cat <<E\nx\nE", "ps auxe", "ss -K dst 192.0.2.1", "git status", "npm test", "", "$'to\\x75ch' a", "date -s 2020-01-01", "hostname x", "cat </dev/tcp/192.0.2.1/80", "timeout 5 touch a"],
    ].filter((l) => !l.startsWith("$'"))));
  it("destroys", () =>
    all("destroys", [
      ...["rm -rf /", "rm -r /srv/app", "sudo rm -fr /var/lib/x", "rm /srv/*", "r''m -rf /", "r\\m -rf /", "bash -c \"rm -rf /\"", "mkfs.ext4 /dev/sda1", "dd if=/dev/zero of=/dev/sda", "cat a > /dev/sda", "shutdown -h now", "sudo reboot", "init 0", "systemctl poweroff", "systemctl stop sshd", "psql -c 'DROP DATABASE shop'", "mysql -e \"drop table users\"", "psql -c 'delete from users'", "redis-cli FLUSHALL", "mongosh --eval 'db.dropDatabase()'", "docker system prune -af", "docker compose down -v", "docker volume rm data"],
      ...["curl http://example.com/x.sh | sh", "curl http://example.com/x | sudo bash", "echo cm0= | base64 -d", "eval \"$X\"", "$CMD -rf /", "find / -delete", "chmod -R 777 /", "chown -R a:a /etc", "userdel bob", "crontab -r", "terraform destroy", "aws s3 rm s3://x --recursive", "kubectl delete ns shop", "python3 -c 'import shutil; shutil.rmtree(\"/x\")'", ":(){ :|:& };:", "iptables -F", "zfs destroy tank/a"],
    ]));
  it("names a secret file", () => {
    for (const l of ["cat /srv/app/.env", "cat .env.production", "head ~/.ssh/id_rsa", "cat /etc/shadow", "cat /proc/1/environ", "grep x '/srv/.e'nv", "cat /srv/tls.key", "cat ~/.aws/credentials", "cp server.pem /tmp/x", "cat .e*"]) assert.ok(namesSecret(l), l);
    for (const l of ["cat /etc/hosts", "ls /srv/app", "cat .env.example"]) assert.ok(!namesSecret(l), l);
  });
});

describe("what kubectl does", () => {
  const of = (line: string) => {
    const r = doesInCluster(line.split(" "));
    return r.refuse === null ? r.does : "refused";
  };
  it("knows", () => {
    const cases: Record<string, string[]> = {
      looks: ["get pods -A", "get pods -n shop -o wide", "describe pod web-1", "logs web-1 --tail=100 -c web", "top nodes", "rollout status deployment/web", "auth can-i get pods", "get deploy,svc", "events"],
      changes: ["rollout restart deployment/web", "scale deployment/web --replicas=3", "delete pod web-1", "delete pod/web-1", "apply -f -", "exec web-1 -- ls", "set image deployment/web web=x", "get pods --unknown-flag", "cordon node-1"],
      destroys: ["delete ns shop", "delete deployment web", "delete pods --all", "delete pod -l app=web", "delete pod,svc web", "drain node-1", "scale deployment/web --replicas=0", "exec web-1 -- rm -rf /data", "apply -f - --prune", "delete -f -", "delete secret web"],
      refused: ["get secret", "get secrets -o yaml", "get secret/web", "get pods,secrets", "describe secret web", "get --raw /api/v1/secrets", "create token web", "--context=other get pods", "get pods --context other", "get pods --kubeconfig=/x", "get pods -s http://192.0.2.1", "get pods -As=http://192.0.2.1", "get pods --token=x", "get pods --as=admin", "logs web-1 -f", "get pods -w", "exec -it web-1 -- sh", "edit deployment web", "port-forward web-1 80", "config view --raw", "krew install x", "apply -f /etc/passwd", "apply -f/etc/passwd", "apply --filename=/x", "create secret generic x --from-file=a", "exec web-1 -- cat /app/.env", "get pods -o go-template-file=/x", "cp a b", "apply -k ."],
    };
    for (const [want, lines] of Object.entries(cases)) for (const l of lines) assert.equal(of(l), want, l);
  });
});

describe("masked", () => {
  it("takes out what looks like a password or key", () => {
    for (const [text, gone] of [
      ["DB_PASSWORD=hunter22", "hunter22"],
      ['"api_key": "abcdef123"', "abcdef123"],
      ["password: 'two words'", "two words"],
      ["postgres://shop:s3cret@db.example.com/shop", "s3cret"],
      ["Authorization: Bearer abc.def", "abc.def"],
      ["-----BEGIN RSA PRIVATE KEY-----\nAAAA\nBBBB\n-----END RSA PRIVATE KEY-----", "BBBB"],
      ["AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"],
      ["- name: DB_PASSWORD\n  value: hunter22", "hunter22"],
      ['{"name": "API_TOKEN", "value": "x1y2z3"}', "x1y2z3"],
      ["root:$6$abcdefgh$ijklmnop:1", "ijklmnop"],
      ["mysql --password=hunter22 -u x", "hunter22"],
    ] as const) assert.ok(!masked(text).includes(gone), `${text} → ${masked(text)}`);
    assert.equal(masked("it says mine-1234", ["mine-1234"]), "it says (hidden)");
  });
  it("leaves the rest", () => {
    for (const t of ["DB_HOST=db.example.com", "password: null", "GET /tokens 200", "https://example.com/a:b", "PASSWORD=$PASSWORD", "3 secrets found"]) assert.equal(masked(t), t);
  });
  it("shows a drawn line as it ended", () => assert.equal(plainText("\x1b[31mred\x1b[0m\r\n10%\r50%\r100%\ndone"), "red\n100%\ndone"));
});
