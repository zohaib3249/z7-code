/** Every word that is typed is somewhere in it. */
export function fitsWords(text: string, typed: string): boolean {
  const all = text.toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}
