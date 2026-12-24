import type { ElementType } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { withBreaks } from "../logic/cells.ts";

/** Our own ready-made parts, which hand the line on to what they draw. */
const OURS = new WeakSet<object>();
export const ours = (parts: Record<string, unknown>) => {
  for (const p of Object.values(parts)) if (typeof p === "function") OURS.add(p);
};

/** As React's own, but what is drawn knows its line in the text: a comment on a clicked place then says where that is. */
export function jsxDEV(type: ElementType, props: Record<string, unknown>, key: string | undefined, several: boolean, source?: { lineNumber: number }) {
  const known = typeof type === "string" || (typeof type === "function" && OURS.has(type));
  // Long paths and names in code go on in the next line at a good place.
  if (type === "code" && typeof props.children === "string" && !props.children.includes("\n")) props = { ...props, children: withBreaks(props.children) };
  const all = known && source ? { ...props, "data-line": source.lineNumber } : props;
  return (several ? jsxs : jsx)(type, all, key);
}
export { Fragment };
