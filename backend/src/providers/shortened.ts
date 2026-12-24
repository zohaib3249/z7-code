/** What the user reads when a chat was made shorter. */
const inK = (tokens: number) => `${Math.max(1, Math.round(tokens / 1000))}k`;
export const shortenedText = (name: string, asked: boolean, before: number | null, after: number | null): string =>
  `${asked ? "This chat is shorter now" : `The chat got long, so ${name} made it shorter`}${before !== null && after !== null ? `: from ${inK(before)} to ${inK(after)} tokens` : ""}. ${name} goes on with a summary of what came before.`;
