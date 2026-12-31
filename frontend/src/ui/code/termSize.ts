// Apart from the terminal itself, which is big.
export const FONT = '"Geist Mono Variable", ui-monospace, monospace';

/** What is written before the first drawing should already fit. */
export function sizeFor(panel: Pick<HTMLElement, "clientWidth" | "clientHeight"> | null) {
  const pen = document.createElement("canvas").getContext("2d")!;
  pen.font = `13px ${FONT}`;
  const { clientWidth: width = 700, clientHeight: height = 280 } = panel ?? {};
  return { cols: Math.max(20, Math.floor((width - 26) / pen.measureText("m").width)), rows: Math.max(5, Math.floor((height - 54) / 21)) };
}
