import { type ReactNode, useEffect, useRef, useState } from "react";

/** From so many rows on not all of them are drawn at once. */
export const MANY = 400;
const PART = 100;

/** Rows of a long file, in parts: each is drawn once it comes near the screen, until then there is as much room as it needs. */
export function InParts<T>({ rows, height, row }: { rows: readonly T[]; /** Of a row, in pixels, about. */ height: number; row: (one: T, i: number) => ReactNode }) {
  const parts = [];
  for (let from = 0; from < rows.length; from += PART) {
    const to = Math.min(rows.length, from + PART);
    parts.push(<Near key={from} height={(to - from) * height}>{() => rows.slice(from, to).map((r, i) => row(r, from + i))}</Near>);
  }
  return parts;
}

function Near({ height, children }: { height: number; children: () => ReactNode }) {
  const [near, setNear] = useState(false);
  const room = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (near) return;
    const watcher = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), { rootMargin: "1000px" });
    watcher.observe(room.current!);
    return () => watcher.disconnect();
  }, [near]);
  return near ? children() : <div ref={room} style={{ height }} />;
}
