// node shot.mjs base out  path:name:w:h:theme ...
import { spawn } from "node:child_process"; import { mkdtempSync, writeFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const [base, ...jobs] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "shot-"));
const p = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const ws = await new Promise((r) => { let b = ""; p.stderr.on("data", (d) => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) r(m[0]); }); });
const s = new WebSocket(ws); await new Promise((r) => (s.onopen = r)); let n = 0; const w = new Map();
s.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { w.get(m.id)(m.result ?? m.error); } };
const send = (method, params = {}, sessionId) => new Promise((r) => { w.set(++n, r); s.send(JSON.stringify({ id: n, method, params, sessionId })); });
for (const j of jobs) {
  const [path, name, width, height, theme, js] = j.split("|");
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }); const { sessionId: id } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Emulation.setDeviceMetricsOverride", { width: +width, height: +height, deviceScaleFactor: 1, mobile: false }, id);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, id);
  await send("Page.navigate", { url: base + path }, id); await new Promise((r) => setTimeout(r, 3000));
  // "click:20,40;60,90" presses there like a mouse, also inside of a closed frame.
  if (js?.startsWith("click:")) for (const at of js.slice(6).split(";")) { const [x, y] = at.split(",").map(Number); for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, id); await new Promise((r) => setTimeout(r, 900)); }
  else if (js) { const r = await send("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true }, id); if (r.exceptionDetails) console.log(name, r.exceptionDetails.exception?.description); else if (r.result?.value !== undefined) console.log(name, r.result.value); await new Promise((r) => setTimeout(r, 900)); }
  const o = await send("Runtime.evaluate", { expression: "document.documentElement.scrollWidth-innerWidth", returnByValue: true }, id); if (o.result.value > 0) console.log(name, "too wide by", o.result.value);
  const { data } = await send("Page.captureScreenshot", {}, id); writeFileSync(`${name}.png`, Buffer.from(data, "base64")); await send("Target.closeTarget", { targetId });
}
p.kill(); await new Promise((r) => p.on("exit", r)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(0);
