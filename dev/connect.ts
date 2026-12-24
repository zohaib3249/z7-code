// What a person does at the first start: working folder, skills repo, and signing in to Jira, Slack and Google.
// Done on the app's own data before the backend starts, because a running one takes this only from its page.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createChatBus } from "../backend/src/chats/bus.ts";
import { ChatStore } from "../backend/src/chats/store.ts";
import { dbFile } from "../backend/src/lib/oldName.ts";
import { readConfig } from "../backend/src/config.ts";
import { openDb } from "../backend/src/db.ts";
import { Keychain } from "../backend/src/lib/keychain.ts";
import { createTeam } from "../backend/src/team.ts";
import { GOOD } from "../backend/src/test/fakeJira.ts";
import { CLIENT } from "../backend/src/test/fakeGoogle.ts";
import { GOOD_TOKEN } from "../backend/src/test/fakeSlack.ts";

const config = readConfig();
// Never on the data of somebody's real copy.
if (!config.dataDir.endsWith("/.z7-code-dev/try/data") || !config.keychainPath) throw new Error("Start this with `pnpm try fresh`.");
mkdirSync(config.dataDir, { recursive: true });
const db = openDb(dbFile(config.dataDir));
const store = new ChatStore(db, createChatBus());
const team = createTeam({ db, store, dataDir: config.dataDir, secrets: new Keychain(config.keychainPath), slackBase: config.slackBase, googleBase: config.googleBase });
const work = join(homedir(), "Work");
team.settings.update({ workingFolder: work, teamRepo: join(work, "team-skills"), notices: "off", setupDone: true });
for (const name of process.argv.slice(2)) store.createProject({ title: name, rootPath: join(work, name) });
await team.jira.connect({ site: "http://localhost:4777", ...GOOD });
await team.slack.connect(GOOD_TOKEN);
const { url } = await team.google.start(CLIENT, config.port);
const back = (await fetch(url, { redirect: "manual" })).headers.get("location");
await team.google.signedIn(new URL(back!).searchParams);
team.close();
db.close();
