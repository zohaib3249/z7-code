import type { Piece } from "../../logic/diffColours.ts";
import type { TokenKind } from "../../logic/highlight.ts";

export const COLOUR: Record<TokenKind, string> = { comment: "text-quiet italic", string: "text-added-ink", number: "text-ask", keyword: "text-violet", type: "text-accent", call: "text-accent", tag: "text-teal", attribute: "text-accent", heading: "font-medium", plain: "" };
const CHANGED = { add: "bg-good/25", del: "bg-bad/25" };

/** One line of code in its colours. `side` = in a diff: what changed in the line stands out. */
export const Coloured = ({ pieces, side }: { pieces: readonly Piece[]; side?: "add" | "del" | undefined }) =>
  pieces.map((p, i) => (
    <span key={i} className={`${COLOUR[p.kind]} ${p.changed && side ? `rounded-[2px] ${CHANGED[side]}` : ""}`}>
      {p.text}
    </span>
  ));
