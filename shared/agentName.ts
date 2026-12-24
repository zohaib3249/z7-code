// The title of an agent, a skill or a rule file is its name in words.

export const titleOf = (name: string) => {
  const words = name.split(/[-_]/).filter(Boolean).map((w) => (/^(ui|api|sql|css|aws|ci)$/i.test(w) ? w.toUpperCase() : w)).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
/** "Report expert" → "report-expert"; empty when nothing usable is left. */
export const nameFrom = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-+|-+$/g, "");
