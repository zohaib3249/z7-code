// The agents a chat's own agent starts have a name each, so that two coders are told apart: "Coder: Maya".

const NAMES = ["Maya", "Leo", "Nora", "Omar", "Ivy", "Sami", "Zara", "Finn", "Lina", "Hugo", "Aisha", "Theo", "Mila", "Idris", "Ruby", "Kai", "Elena", "Bilal", "Juno", "Oscar", "Sana", "Felix", "Tara", "Yusuf", "Clara", "Jonas", "Hana", "Marco", "Layla", "Rafi", "Stella", "Adam", "Vera", "Tariq", "Nina", "Otis", "Yara", "Emil", "Dina", "Silas"];

/** One that nobody in this chat has yet. Each chat begins somewhere else in the list. */
export function newAgentName(chat: string, taken: ReadonlySet<string>): string {
  const from = [...chat].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  for (let round = 1; ; round += 1)
    for (let i = 0; i < NAMES.length; i += 1) {
      const name = NAMES[(from + i) % NAMES.length]! + (round === 1 ? "" : ` ${round}`);
      if (!taken.has(name)) return name;
    }
}

/** Those from before have none. */
export const fullName = ({ title, who }: { title: string; who?: string | null | undefined }): string => (who ? `${title}: ${who}` : title);
