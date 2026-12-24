#!/usr/bin/env node
// Stands in for remote/bin/z7-remote: the same orders and answers, but the "private network" is one port on
// 127.0.0.1 ($FAKE_HELPER_PORT). How it is comes from the file $FAKE_HELPER (json, read again when it changes); without
// one it is ready. With $FAKE_HELPER_PLAIN there is no TLS, and it fills in the right Host itself.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, watchFile, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const NAME = "z7-code.made-up.ts.net";
const file = process.env.FAKE_HELPER ?? "";
const plain = Boolean(process.env.FAKE_HELPER_PLAIN);
const say = (state) => process.stdout.write(`${JSON.stringify(state)}\n`);
const now = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { is: "ready", name: NAME });

const lines = createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", (line) => JSON.parse(line).do === "leave" && process.exit(0));
lines.once("line", (first) => {
  const { dir, to, secret } = JSON.parse(first);
  writeFileSync(join(dir, "tailscaled.state"), "the key");
  const target = new URL(to);
  const pass = (req) => {
    const headers = { ...req.headers, "x-z7-helper": req.headers["x-no-secret"] ? "made up" : secret, "x-z7-device": encodeURIComponent(process.env.FAKE_HELPER_DEVICE ?? "annas-phone") };
    if (plain) headers.host = req.headers["x-host"] ?? NAME;
    return http.request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers, agent: false });
  };
  const server = plain ? http.createServer() : https.createServer(certificate());
  server.on("request", (req, res) => {
    const out = pass(req);
    out.on("response", (r) => r.pipe(res.writeHead(r.statusCode, r.headers)));
    out.on("error", () => res.destroy());
    req.pipe(out);
  });
  server.on("upgrade", (req, socket, head) => {
    const out = pass(req);
    const end = () => (socket.destroy(), out.destroy());
    socket.on("error", end);
    out.on("error", end);
    out.on("response", (r) => socket.end(`HTTP/1.1 ${r.statusCode} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`));
    out.on("upgrade", (r, back, first) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
      if (first.length) socket.write(first);
      if (head.length) back.write(head);
      back.on("error", end).on("close", end);
      socket.on("close", end);
      back.pipe(socket).pipe(back);
    });
    out.end();
  });
  say({ is: "starting" });
  server.listen(Number(process.env.FAKE_HELPER_PORT), "127.0.0.1", () => say(now()));
  if (file) watchFile(file, { interval: 100 }, () => say(now()));
});

function certificate() {
  const at = mkdtempSync(join(tmpdir(), "z7-fake-"));
  execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${NAME}`, "-keyout", join(at, "key"), "-out", join(at, "cert")], { stdio: "ignore" });
  const both = { key: readFileSync(join(at, "key")), cert: readFileSync(join(at, "cert")) };
  rmSync(at, { recursive: true });
  return both;
}
