import { test } from "node:test";
import assert from "node:assert/strict";
import { pickTerminal, TerminalLine, type LineState } from "./terminal.ts";

function setup() {
  const sockets: { onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: { code: number }) => void) | null; readyState: number; sent: string[]; send(d: string): void; close(): void }[] = [];
  const drawn: (() => void)[] = [];
  const said: string[] = [];
  let text = "";
  const line = new TerminalLine(
    { write: (d, done) => ((text += d), drawn.push(done)), clear: () => (text = ""), size: (c, r) => said.push(`${c}x${r}`) },
    (state: LineState, code) => said.push(code === null ? state : `${state} ${code}`),
    () => {
      const s = { onmessage: null, onclose: null, readyState: 1, sent: [] as string[], send: (d: string) => void s.sent.push(d), close: () => {} };
      sockets.push(s);
      return s;
    },
  );
  const get = (m: object, n = sockets.length - 1) => sockets[n]!.onmessage!({ data: JSON.stringify(m) });
  return { line, sockets, drawn, said, get, text: () => text };
}

test("what was there before comes first, and answers to old questions in it are not typed again", () => {
  const { line, sockets, drawn, get, text } = setup();
  line.resize(90, 20);
  get({ t: "size", cols: 80, rows: 24 });
  get({ t: "out", d: "old" });
  line.type("\x1b[?1;2c");
  assert.ok(!sockets[0]!.sent.some((s) => s.includes('"in"')));
  drawn[0]!();
  line.type("ls\r");
  get({ t: "out", d: " new" });
  drawn[1]!();
  assert.deepEqual(sockets[0]!.sent.slice(1).map((s) => JSON.parse(s)), [{ t: "size", cols: 90, rows: 20 }, { t: "drawn", n: 3 }, { t: "in", d: "ls\r" }, { t: "drawn", n: 4 }]);
  assert.equal(text(), "old new");
});

test("a lost connection comes back with everything once; one that ended or is closed does not", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sockets, said, get, text } = setup();
  get({ t: "out", d: "one" });
  sockets[0]!.onclose!({ code: 1006 });
  t.mock.timers.tick(300);
  assert.equal(sockets.length, 2);
  get({ t: "out", d: "one two" });
  assert.equal(text(), "one two");
  get({ t: "end", code: 3 });
  sockets[1]!.onclose!({ code: 1006 });
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 2);
  assert.deepEqual(said, ["open", "lost", "open", "ended 3"]);
  const gone = setup();
  gone.sockets[0]!.onclose!({ code: 4404 });
  t.mock.timers.tick(60_000);
  assert.deepEqual([gone.said, gone.sockets.length], [["closed"], 1]);
});

test("the terminal in the address, or the closest one", () => {
  const list = [1, 3].map((number) => ({ id: String(number), number, program: "zsh", busy: false, over: false }));
  assert.deepEqual([1, 2, 3, 9].map((n) => pickTerminal(list, n)?.number), [1, 1, 3, 3]);
  assert.equal(pickTerminal([], 1), null);
});
