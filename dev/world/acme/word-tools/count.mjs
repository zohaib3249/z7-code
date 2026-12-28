import { readFileSync } from "node:fs";

const [file = "README.md"] = process.argv.slice(2);
const most = Number(process.env.WORDS_MOST);
try {
  const words = readFileSync(file, "utf8").split(/\s+/).filter(Boolean).length;
  console.log(`${file} has ${words} words.${words > most ? ` That is more than ${most}.` : ""}`);
} catch {
  console.error(`There is no file ${file} here.`);
  process.exit(1);
}
