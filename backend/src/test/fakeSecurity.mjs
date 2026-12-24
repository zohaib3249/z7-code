#!/usr/bin/env node
// Stands in for Apple's `security`: keeps entries in $FAKE_KEYCHAIN (a json file) and every command line in $FAKE_KEYCHAIN.log.
// With $FAKE_KEYCHAIN.locked there, nothing works, as with a locked Keychain.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.env.FAKE_KEYCHAIN;
if (!file) process.exit(2);
const argv = process.argv.slice(2);
appendFileSync(`${file}.log`, `${JSON.stringify(argv)}\n`);
const locked = existsSync(`${file}.locked`);
const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
const option = (args, name) => args[args.indexOf(name) + 1];

/** The exit code, as the real one gives it. */
function run(args) {
  if (locked) return 36;
  const all = read();
  const key = `${option(args, "-s")}/${option(args, "-a")}`;
  if (args[0] === "add-generic-password") all[key] = args.includes("-X") ? Buffer.from(option(args, "-X"), "hex").toString("utf8") : option(args, "-w");
  else if (!(key in all)) return 44;
  else if (args[0] === "find-generic-password") return process.stdout.write(`${all[key]}\n`), 0;
  else if (args[0] === "delete-generic-password") delete all[key];
  else return 2;
  writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  return 0;
}

if (argv[0] === "-i") {
  for (const line of readFileSync(0, "utf8").split("\n")) if (line.trim() !== "") run([...line.trim().matchAll(/"([^"]*)"|\S+/g)].map((m) => m[1] ?? m[0]));
} else process.exitCode = run(argv);
