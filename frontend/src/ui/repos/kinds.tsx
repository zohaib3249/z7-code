import { Icon, type IconName } from "../icons.tsx";

/** Each kind has its own drawing, and its name stands beside it. */
const KINDS: Record<string, IconName> = {
  table: "table",
  collection: "table",
  stream: "stream",
  queue: "stream",
  topic: "stream",
  API: "plug",
  files: "bucket",
  config: "gear",
  package: "artifact",
  cache: "clock",
};

export function KindIcon({ kind, size = 15 }: { kind: string; size?: number }) {
  return <Icon name={KINDS[kind] ?? "flows"} size={size} className="text-quiet" />;
}

export const WAY = {
  writes: { line: "stroke-accent", fill: "fill-accent" },
  reads: { line: "stroke-good", fill: "fill-good" },
  both: { line: "stroke-quiet", fill: "fill-quiet" },
} as const;
