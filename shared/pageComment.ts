/** A comment on something in a page of the preview is kept as a line comment: `path` names the page, `code` what was picked. */
export const pagePath = (address: string): string => `page:${address}`;
/** "/reports" of the page it is on. Null = it is on a line of a file or plan. */
export const pageOf = (path: string): string | null => (path.startsWith("page:") ? path.slice(5) : null);

export interface Picked {
  /** "Download CSV button" */
  name: string;
  /** What Claude finds it by: where it is, its HTML, its components. */
  about: string;
}
export const pickedText = ({ name, about }: Picked): string => `${name.replace(/\s+/g, " ").trim()}\n${about}`.slice(0, 2000);
export function readPicked(code: string): Picked {
  const [name = "", ...rest] = code.split("\n");
  return { name, about: rest.join("\n") };
}
