/** Each has the secret as its last group, or is one as a whole. */
const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  /\bATATT[A-Za-z0-9_=-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'<>]+:)([^\s@/<>${["']{4,})(?=@)/gi,
  // In a page, `token: next(id)` is code. Only text in quotes, or a line of its own as in a settings file, is a value.
  /(\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)\b["']?\s*[:=]\s*["'`])((?=[^"'`\s]*\d)(?=[^"'`\s]*[a-z])[^"'`\s<>{}$]{8,})(?=["'`])/gi,
  /(^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_?KEY)[A-Z0-9_]*[ \t]*=[ \t]*)((?=\S*\d)[^\s"'`<>{}$(;]{8,})(?=[ \t]*$)/gm,
];
const GONE = "[taken out]";

/** Whatever looks like a password or key is replaced; nothing of it is kept. */
export function takeOutSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const one of SECRETS) {
    out = out.replace(one, (whole: string, before: unknown, value: unknown) => {
      const kept = typeof value === "string" && typeof before === "string" ? before : "";
      if ((kept === "" ? whole : (value as string)).includes(GONE)) return whole;
      count += 1;
      return kept + GONE;
    });
  }
  return { text: out, count };
}
