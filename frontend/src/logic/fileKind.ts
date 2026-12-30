import { nameOf } from "./tree.ts";

/** What stands before the name of a file: one or two signs, or a picture. */
export type FileKind = { sign: string } | { icon: "file" | "picture" | "lock" | "gear" | "terminal" | "database" | "book" | "table" | "archive" | "play" };

const sign = (s: string, ends: string) => ends.split(" ").map((e) => [e, { sign: s }] as const);
const icon = (i: Extract<FileKind, { icon: string }>["icon"], ends: string) => ends.split(" ").map((e) => [e, { icon: i }] as const);
const BY_END = new Map<string, FileKind>([
  ...sign("TS", "ts mts cts"),
  ...sign("JS", "js mjs cjs"),
  ...sign("<>", "tsx jsx html htm vue svelte astro xml hbs"),
  ...sign("{}", "json jsonc json5 webmanifest ipynb"),
  ...sign("#", "css scss sass less"),
  ...sign("PY", "py pyi"),
  ...sign("GO", "go"),
  ...sign("RS", "rs"),
  ...sign("RB", "rb"),
  ...sign("JV", "java"),
  ...sign("KT", "kt kts"),
  ...sign("SW", "swift"),
  ...sign("C#", "cs"),
  ...sign("C", "c h"),
  ...sign("C+", "cpp cc hpp"),
  ...sign("PH", "php"),
  ...sign("TF", "tf tfvars hcl"),
  ...icon("book", "md mdx rst"),
  ...icon("picture", "png jpg jpeg gif webp svg ico avif bmp"),
  ...icon("terminal", "sh bash zsh fish"),
  ...icon("database", "sql db sqlite"),
  ...icon("table", "csv tsv xlsx xlsm xlsb xls xltx ods numbers"),
  ...icon("gear", "yaml yml toml ini conf cfg env properties editorconfig gitignore gitattributes npmrc dockerignore"),
  ...icon("archive", "zip rar 7z tar tgz tbz2 txz gz bz2 xz zst jar war iso cab"),
  ...icon("play", "mp4 m4v mov webm mp3 m4a aac wav ogg opus flac"),
  ...sign("PD", "pdf"),
  ...sign("W", "docx doc docm"),
  ...sign("P", "pptx ppt pptm"),
  ...icon("lock", "lock pem key"),
]);
const BY_NAME = new Map<string, FileKind>([...icon("gear", "dockerfile makefile"), ...icon("lock", "package-lock.json pnpm-lock.yaml")]);

export function fileKind(path: string): FileKind {
  const name = nameOf(path).toLowerCase();
  return BY_NAME.get(name) ?? BY_END.get(name.slice(name.lastIndexOf(".") + 1)) ?? { icon: "file" };
}
