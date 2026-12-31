import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/** Everything that is loaded with this file, and not only when it is needed. */
function loadedWith(file: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const look = (at: string) => {
    if (files.has(at) || !existsSync(at)) return;
    files.add(at);
    if (!/\.tsx?$/.test(at)) return;
    for (const [, what, from] of readFileSync(at, "utf8").matchAll(/^(?:import|export)\s(?:([^"';]*?)\sfrom\s)?"([^"]+)";/gm)) {
      if (what?.startsWith("type ")) continue;
      if (from!.startsWith(".")) look(join(dirname(at), from!));
      else packages.add(from!);
    }
  };
  look(file);
  return { files, packages };
}
const src = join(import.meta.dirname, "..");
const names = (of: Set<string>) => [...of].map((f) => relative(src, f));

test("what opens the app has the left bar, and no page or big package", () => {
  const { files, packages } = loadedWith(join(src, "main.tsx"));
  assert.ok(names(files).includes("ui/Sidebar.tsx"));
  assert.deepEqual(names(files).filter((f) => f.startsWith("pages/") || f.startsWith("ui/chat/")), []);
  assert.deepEqual([...packages].filter((p) => !/^react(-dom|$|\/)/.test(p)), []);
});

test("no page brings the code editor with it: that is 4 MB", () => {
  for (const page of ["Servers", "Databases", "Settings", "Inbox", "NewChat", "Artifacts"]) assert.deepEqual(names(loadedWith(join(src, `pages/${page}.tsx`)).files).filter((f) => /\/monaco\.ts$/.test(f)), [], page);
  assert.deepEqual(names(loadedWith(join(src, "ui/chat/ChatPage.tsx")).files).filter((f) => /\/monaco\.ts$/.test(f)), []);
});
