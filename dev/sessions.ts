// What the user of the made-up world talked about with Claude in the terminal, for "Continue a Claude session".
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { FakeSessionFile } from "../backend/src/test/fakeSession.ts";

const home = process.argv[2]!;
if (!home.endsWith("/.z7-code-dev/try/home")) throw new Error("Start this with `pnpm try`.");
const claude = join(home, ".claude");
const shop = join(realpathSync(home), "Work/web-app");
const HOUR = 3_600_000;
const make = (hoursAgo: number, branch: string, fill: (s: FakeSessionFile) => void, cwd = shop) => {
  const s = new FakeSessionFile(cwd, { gitBranch: branch }, Date.now() - hoursAgo * HOUR);
  fill(s);
  return { file: s, path: s.save(claude) };
};

const crc = (bytes: Buffer) => {
  let c = ~0;
  for (const b of bytes) for (let i = 0, x = (c ^= b); i < 8; i++) c = x = x & 1 ? (x >>> 1) ^ 0xedb88320 : x >>> 1;
  return ~c >>> 0;
};
/** A small picture in one colour, with a bar across. */
function picture(): string {
  const [w, h] = [240, 90];
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, () => (y > 60 ? [214, 69, 65] : [236, 238, 241])).flat()])));
  const part = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), part("IHDR", head), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))]).toString("base64");
}

const { file, path } = make(3, "main", (s) => {
  s.asks([{ type: "text", text: "The checkout button is cut off on small phones. Here is how it looks. Can you find out why?" }, { type: "image", source: { type: "base64", media_type: "image/png", data: picture() } }]);
  s.says("I look at the page and its styles first.");
  s.uses("toolu_a1", "Grep", { pattern: "checkout", path: shop });
  s.gets("toolu_a1", "src/checkout.tsx\nsrc/checkout.css");
  s.uses("toolu_a2", "Read", { file_path: `${shop}/src/checkout.css` });
  s.gets("toolu_a2", ".checkout {\n  width: 420px;\n}\n");
  s.uses("toolu_a3", "Agent", { subagent_type: "Explore", description: "Find other fixed widths", prompt: "Look for fixed widths in the styles of this repo." });
  s.gets("toolu_a3", [{ type: "text", text: "Two more: src/cart.css line 12 and src/header.css line 3." }]);
  s.says("The button has a fixed width of **420px**, wider than a small phone.\n\n- `src/checkout.css` line 2 sets it\n- `src/cart.css` and `src/header.css` do the same\n\nShall I replace all three with `max-width`?");
  s.asks("Yes, but only the checkout for now");
  s.uses("toolu_a4", "Edit", { file_path: `${shop}/src/checkout.css`, old_string: "width: 420px;", new_string: "max-width: 420px;" });
  s.gets("toolu_a4", "The file has been updated.");
  s.uses("toolu_a5", "Bash", { command: "npm test", description: "Run the tests" });
  s.gets("toolu_a5", "12 tests passed");
  s.says("Done. The button now shrinks with the screen, and all 12 tests pass. The cart and the header still have their fixed widths.");
});
const helper = new FakeSessionFile(shop, { isSidechain: true }, Date.now() - 3 * HOUR);
helper.asks("Look for fixed widths in the styles of this repo.");
helper.uses("toolu_h1", "Grep", { pattern: "width: [0-9]+px" });
helper.gets("toolu_h1", "src/cart.css:12\nsrc/header.css:3");
helper.says("Two more: src/cart.css line 12 and src/header.css line 3.");
const beside = join(path.replace(/\.jsonl$/, ""), "subagents");
mkdirSync(beside, { recursive: true });
writeFileSync(join(beside, "agent-a1.jsonl"), helper.text());
writeFileSync(join(beside, "agent-a1.meta.json"), JSON.stringify({ agentType: "Explore", toolUseId: "toolu_a3" }));
file.note({ type: "ai-title", aiTitle: "Checkout button cut off on small phones" });
file.save(claude);

make(27, "main", (s) => {
  for (let i = 1; i <= 34; i++) {
    s.asks(i === 1 ? "Explain how the cart keeps its items, step by step" : `And what happens in step ${i}?`);
    s.says(`Step ${i}: the cart writes its items to the browser's storage and reads them back when the page opens.`);
  }
});
make(50, "speed-up-search", (s) => (s.asks("Speed up the search, it takes two seconds"), s.says("It loads all products first. I would ask for one page of them.")), join(shop, ".claude/worktrees/speed-up-search"));
make(76, "main", (s) => (s.asks("Write a test for the discount codes"), s.says("Added three tests, all pass.")), join(shop, "src"));
make(24 * 9, "main", (s) => (s.asks("Why is the build so slow?"), s.says("Most of the time goes into the type check.")));
make(24 * 20, "newsletter", (s) => (s.asks("Add a newsletter box to the footer"), s.says("It is in the footer now.")));
make(24 * 41, "main", (s) => (s.asks("Upgrade React and fix what breaks"), s.says("Done, two components needed a change.")));
