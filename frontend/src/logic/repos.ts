/** The repo a file lies in: "" = the chat's own, else the folder of one inside it. */
export const repoOf = (path: string, inner: readonly { path: string }[]): string => inner.reduce((best, r) => (r.path.length > best.length && path.startsWith(`${r.path}/`) ? r.path : best), "");

/** Files by the repo they belong to, the chat's own first. Only repos with files. */
export function byRepo<F extends { path: string }>(files: readonly F[], inner: readonly { path: string; branch: string | null }[]): { path: string; branch: string | null; files: F[] }[] {
  return [{ path: "", branch: null }, ...inner].map((r) => ({ ...r, files: files.filter((f) => repoOf(f.path, inner) === r.path) })).filter((r) => r.files.length > 0);
}
