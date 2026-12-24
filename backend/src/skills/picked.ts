/** Skills the user asked for by name, like `/add-a-page`. `open` = how each one here is opened. Said beside the message, which stays as it was written. */
export function pickedText(text: string, open: Readonly<Record<string, string>> | undefined): string {
  if (!open) return "";
  const names = [...new Set([...text.matchAll(/(?<=^|\s)\/([A-Za-z0-9][\w-]*)(?![\w/.-])/g)].map((m) => m[1]!))].filter((n) => Object.hasOwn(open, n));
  return names.length === 0 ? "" : `The user picked ${names.map((n) => `the skill ${n}`).join(" and ")} for this message. Before anything else ${names.map((n) => open[n]).join(", and ")}, then follow it.\n\n`;
}
