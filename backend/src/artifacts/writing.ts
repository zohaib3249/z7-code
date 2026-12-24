/**
 * The text fields of a call that Claude is still writing: `{"title":"Sales","text":"<h1>Sa` gives title "Sales" and
 * text "<h1>Sa". Only what is flat text is of use here.
 */
export function fieldsSoFar(json: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  let at = json.indexOf("{") + 1;
  if (at === 0) return out;
  for (;;) {
    const name = textAt(json, at);
    if (name === null || !name.whole) return out;
    at = skip(json, name.end);
    if (json[at] !== ":") return out;
    at = skip(json, at + 1);
    if (json[at] !== '"') return out;
    const value = textAt(json, at)!;
    out[name.text] = value.text;
    if (!value.whole) return out;
    at = skip(json, value.end);
    if (json[at] !== ",") return out;
    at += 1;
  }
}

const skip = (json: string, at: number) => {
  while (at < json.length && /\s/.test(json[at]!)) at += 1;
  return at;
};

function textAt(json: string, from: number): { text: string; end: number; whole: boolean } | null {
  const start = skip(json, from);
  if (json[start] !== '"') return null;
  let at = start + 1;
  while (at < json.length && json[at] !== '"') at += json[at] === "\\" ? 2 : 1;
  const whole = at < json.length;
  let raw = json.slice(start + 1, whole ? at : json.length);
  // The end can stand in the middle of a sign like \n or é.
  if (!whole) raw = raw.replace(/(^|[^\\])((?:\\\\)*)\\(?:u[0-9a-fA-F]{0,3})?$/, "$1$2");
  try {
    return { text: JSON.parse(`"${raw}"`) as string, end: at + 1, whole };
  } catch {
    return { text: "", end: at + 1, whole: false };
  }
}
