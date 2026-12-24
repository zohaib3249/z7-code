// The helper: a small program of ours that runs in a container for as long as a connection is open. It listens on
// 127.0.0.1 in the pod, on a port the pod picks, and passes what comes there on to one address, the database's.
// There is one for Python and one for Node; the container gets the one it can run.
// It arrives by its input and stays in memory: nothing is written or installed there. It says nothing of where it leads.
//
// Its input: the length of the code and the code, then one line "host port key seconds", then an empty line now and then.
// It ends when its input ends, and when nothing came for that many seconds: a dead `kubectl exec` is not always noticed
// in the pod. Whoever connects has to begin with the key, so nothing else in the pod or on this computer gets through.
// It starts with one connection to the database, so what is wrong shows at once; the first one who comes gets that.

export const TOOL = "z7:tool ";
export const PORT = "z7:port ";
export const NONE = "z7:none";
export const FAILED = "z7:failed";
const MOST = 32;
const DIAL_S = 15;
const SPARE_S = 5;

// Reads as Python 2.7 and 3 both do. Two small threads for each connection: they sleep until something comes.
const PYTHON = `
import os, select, socket, threading
def say(fd, t):
    os.write(fd, (t + "\\n").encode("utf-8", "replace"))
def line():
    b = b""
    while not b.endswith(b"\\n"):
        c = os.read(0, 1)
        if not c: os._exit(0)
        b += c
    return b
try: os.nice(10)
except Exception: pass
h, p, key, wait = line().decode("ascii").split()
key = key.encode("ascii")
lock = threading.Lock()
held = {"n": 0, "spare": None}
def dial():
    s = socket.create_connection((h, int(p)), ${DIAL_S})
    s.settimeout(None)
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    return s
def take():
    with lock:
        s = held["spare"]
        held["spare"] = None
    return s
def drop(s):
    try: s.close()
    except Exception: pass
def copy(a, b):
    try:
        while 1:
            d = a.recv(65536)
            if not d: break
            b.sendall(d)
    except Exception: pass
    for s in (a, b):
        try: s.shutdown(socket.SHUT_RDWR)
        except Exception: pass
def start(f, *a):
    t = threading.Thread(target=f, args=a)
    t.daemon = True
    t.start()
    return t
def serve(c):
    s = None
    try:
        c.settimeout(10)
        got = b""
        while len(got) < len(key):
            d = c.recv(len(key) - len(got))
            if not d: return
            got += d
        if got != key: return
        c.settimeout(None)
        c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        try: s = take() or dial()
        except Exception as e:
            say(2, "${FAILED} %s %s" % (type(e).__name__, e))
            return
        t = start(copy, c, s)
        copy(s, c)
        t.join()
    except Exception: pass
    finally:
        drop(c)
        if s: drop(s)
        with lock: held["n"] -= 1
def accept(l):
    while 1:
        try: c = l.accept()[0]
        except Exception: os._exit(4)
        with lock:
            full = held["n"] >= ${MOST}
            if not full: held["n"] += 1
        if full: drop(c)
        else:
            try: start(serve, c)
            except Exception:
                drop(c)
                with lock: held["n"] -= 1
def unused():
    s = take()
    if s: drop(s)
try: held["spare"] = dial()
except Exception as e:
    say(2, "${FAILED} %s %s" % (type(e).__name__, e))
    os._exit(3)
threading.stack_size(262144)
l = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
l.bind(("127.0.0.1", 0))
l.listen(16)
start(accept, l)
t = threading.Timer(${SPARE_S}, unused)
t.daemon = True
t.start()
say(1, "${PORT}%d" % l.getsockname()[1])
while 1:
    if not select.select([0], [], [], float(wait))[0] or not os.read(0, 4096): os._exit(0)
`;

const NODE = `
var net = require("net"), i = process.stdin, to = null, last = Date.now(), text = "", n = 0, spare = null;
try { require("os").setPriority(10); } catch (e) {}
function bye() { process.exit(0); }
function say(e) { try { process.stderr.write("${FAILED} " + (e.code || "") + " " + (e.errors || []).map(function (x) { return x.code; }) + "\\n"); } catch (x) {} }
function dial(then) {
  var s = net.connect(Number(to[1]), to[0]), over = false;
  function end(e) { if (over) return; over = true; clearTimeout(late); if (e) s.destroy(); then(e, s); }
  var late = setTimeout(function () { end({ code: "ETIMEDOUT" }); }, ${DIAL_S}000);
  s.on("error", end); s.on("connect", function () { s.setNoDelay(true); s.setKeepAlive(true, 60000); end(); });
}
function take(then) { var s = spare; spare = null; if (s && !s.destroyed) then(null, s); else dial(then); }
function serve(c) {
  if (n >= ${MOST}) return c.destroy();
  n++;
  var key = Buffer.from(to[2]), got = Buffer.alloc(0), up = null;
  var late = setTimeout(function () { c.destroy(); }, 10000);
  c.setNoDelay(true);
  c.on("error", function () {});
  c.on("close", function () { n--; clearTimeout(late); if (up) up.destroy(); });
  c.on("data", function first(d) {
    got = Buffer.concat([got, d]);
    if (got.length < key.length) return;
    clearTimeout(late); c.removeListener("data", first); c.pause();
    if (got.slice(0, key.length).compare(key) !== 0) return c.destroy();
    if (got.length > key.length) c.unshift(got.slice(key.length));
    take(function (e, s) {
      if (e) { say(e); return c.destroy(); }
      if (c.destroyed) return s.destroy();
      up = s;
      s.on("close", function () { c.end(); });
      c.pipe(s); s.pipe(c);
    });
  });
}
function begin() {
  dial(function (e, s) {
    if (e) { say(e); return setTimeout(function () { process.exit(3); }, 20); }
    spare = s;
    setTimeout(function () { if (spare) spare.destroy(); spare = null; }, ${SPARE_S}000);
    var l = net.createServer(serve);
    l.on("error", function () { process.exit(4); });
    l.listen(0, "127.0.0.1", function () { process.stdout.write("${PORT}" + l.address().port + "\\n"); });
  });
  setInterval(function () { if (Date.now() - last > Number(to[3]) * 1000) bye(); }, Math.min(5000, Number(to[3]) * 250));
}
function hear(d) {
  last = Date.now();
  if (to) return;
  text += d;
  var at = text.indexOf("\\n");
  if (at >= 0) { to = text.slice(0, at).split(" "); begin(); }
}
i.on("data", hear); i.on("end", bye); i.on("error", bye); process.stdout.on("error", bye);
hear(rest);
`;

/** Takes the code from the input and runs it. Short, as it stands in the address of the call to the cluster. */
const LOAD = {
  python: `import os
def r(n):
 b=b""
 while len(b)<n:
  c=os.read(0,n-len(b))
  if not c: os._exit(0)
  b+=c
 return b
n=b""
while not n.endswith(b"\\n"): n+=r(1)
exec(r(int(n)).decode("ascii"))`,
  node: `var b=Buffer.alloc(0),i=process.stdin;i.on("end",function(){process.exit(0)});i.on("data",function f(d){b=Buffer.concat([b,d]);var a=b.indexOf(10),n=Number(b.slice(0,a));if(a<0||b.length<a+1+n)return;i.removeListener("data",f);new Function("require","rest",String(b.slice(a+1,a+1+n)))(require,String(b.slice(a+1+n)))})`,
};
export type Language = keyof typeof LOAD;
const CODE: Record<Language, string> = { python: PYTHON, node: NODE };

/** What `TOOL` is answered with. */
export const codeFor = (language: Language): string => {
  const code = CODE[language];
  return `${Buffer.byteLength(code)}\n${code}`;
};

const PYTHONS = "python3 python /usr/local/bin/python3 /usr/bin/python3 /opt/venv/bin/python /app/.venv/bin/python /venv/bin/python";
const NODES = "node /usr/local/bin/node /usr/bin/node /nodejs/bin/node";
/** Conda, pyenv and those with only a number in their name; nvm. Looked at last. */
const RARE_PYTHONS = "/opt/*/bin/python3 /root/*conda*/bin/python3 /root/.pyenv/versions/*/bin/python3 /home/*/.pyenv/versions/*/bin/python3 /usr/local/bin/python3.[0-9] /usr/local/bin/python3.[0-9][0-9] /usr/bin/python3.[0-9] /usr/bin/python3.[0-9][0-9]";
const RARE_NODES = "/opt/*/bin/node /root/.nvm/versions/node/*/bin/node /home/*/.nvm/versions/node/*/bin/node /usr/local/nvm/versions/node/*/bin/node";
/**
 * The shell of the container starts the first one that really works, Python before Node, and says which. The search path
 * can be bare, so the usual folders and the programs that run in the container right now are looked at too: the app itself
 * is one of them, wherever its image keeps it. Settings of
 * the app in there would also load its own parts into ours.
 */
export const STARTING: string[] = [
  "sh",
  "-c",
  `unset NODE_OPTIONS PYTHONHOME; p=; n=; for e in /proc/[0-9]*/exe; do e=$(readlink "$e" 2>/dev/null) || continue; case " $p $n " in *" $e "*) continue;; esac; case \${e##*/} in python*) p="$p $e";; node*) n="$n $e";; esac; done
for t in ${PYTHONS} $p ${RARE_PYTHONS}; do command -v "$t" >/dev/null 2>&1 && "$t" -E -S -c "import select, socket, threading" </dev/null >/dev/null 2>&1 || continue; echo "${TOOL}python"; exec "$t" -E -S -c "$1"; done
for t in ${NODES} $n ${RARE_NODES}; do command -v "$t" >/dev/null 2>&1 && "$t" -e 0 </dev/null >/dev/null 2>&1 || continue; echo "${TOOL}node"; exec "$t" --max-old-space-size=32 -e "$2"; done
echo ${NONE}`,
  "helper",
  LOAD.python,
  LOAD.node,
];
/** For images without a shell. The last two are the program the container was started with, whatever its name. */
export const ALONE: readonly [program: string, language: Language][] = [
  ...["python3", "/usr/bin/python3", "/usr/local/bin/python3", "python"].map((p): [string, Language] => [p, "python"]),
  ...["node", "/nodejs/bin/node", "/usr/local/bin/node"].map((p): [string, Language] => [p, "node"]),
  ["/proc/1/exe", "python"],
  ["/proc/1/exe", "node"],
];
export const startingAlone = (program: string, language: Language): string[] => [program, ...(language === "python" ? ["-E", "-S", "-c"] : ["-e"]), LOAD[language]];
