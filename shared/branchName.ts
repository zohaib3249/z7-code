// Rules for names of branches. Used by the page (while typing) and by the server (before anything is made).

const MAX_LENGTH = 100;

/** What a person typed → how the branch would be called: spaces become dashes. */
export const typedBranch = (text: string): string => text.trim().replace(/\s+/g, "-");

/** Why git would not take this name, in plain words. Null = it is fine. */
export function branchProblem(name: string): string | null {
  if (name === "") return "Type a name for the branch.";
  if (name.length > MAX_LENGTH) return `This name is too long. Use at most ${MAX_LENGTH} letters.`;
  if (/[~^:?*[\\\u0000- \u007f"'`$;&|<>(){}!#%]/.test(name) || name.includes("@{") || name === "@") return "Use only letters, numbers, dashes, dots and / in the name.";
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.includes("//") || name.includes("..")) return "A name can't start with a dash, end with a dot, or have two dots or slashes in a row.";
  if (name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) return "No part of the name can start with a dot or end with .lock.";
  if (name.toUpperCase() === "HEAD") return "This name means something else to git. Choose another one.";
  return null;
}

/** Any text → a short branch name of plain letters, numbers and dashes. */
export function branchFrom(text: string, maxWords = 6): string {
  const words = text
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join("-")
    .slice(0, 50)
    .replace(/-+$/, "");
  return words === "" || words === "head" ? "update" : words;
}
