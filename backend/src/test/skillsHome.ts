import type { TestContext } from "node:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { SettingsStore } from "../settings/store.ts";
import { Places } from "../skills/places.ts";
import { newStore } from "./fixtures.ts";
import { tempHome } from "./tempHome.ts";

/** A repo, a team rules repo and a data folder on disk. */
export function skillsHome(t: TestContext) {
  const { db, store } = newStore();
  const home = tempHome();
  const dir = realpathSync(home.dir);
  t.after(home.cleanup);
  const changes = new Changes();
  const settings = new SettingsStore(db, changes, join(dir, "data"));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "shop/.git"), { recursive: true });
  mkdirSync(join(dir, "team/global"), { recursive: true });
  mkdirSync(join(dir, "team/repos/web-shop"), { recursive: true });
  const project = store.createProject({ title: "shop", rootPath: join(dir, "shop") });
  const places = new Places({ store, settings, dataDir: join(dir, "data") });
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const useTeam = () => settings.update({ teamRepo: join(dir, "team") });
  return { db, store, dir, changes, settings, project, places, put, useTeam, read: (p: string) => readFileSync(join(dir, p), "utf8") };
}
