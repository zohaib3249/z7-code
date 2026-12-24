import { useMemo, useRef, useState } from "react";
import type { DbRows } from "../../../../shared/database.ts";
import { arrange, AS_IS, hide, isAsIs, keysOf, move, pin, type Layout } from "../../logic/database/columns.ts";
import { countText } from "../../logic/database/grid.ts";
import { Button, type MenuItem } from "../bits.tsx";
import { TickList } from "../Select.tsx";
import { SMALL, useBench } from "./desk.tsx";

/** The columns as the user put them. `key` = what they are of. */
export function useColumns(key: string, columns: DbRows["columns"]) {
  const { desk, say } = useBench();
  const [layout, setLayout] = useState<Layout>(() => desk.layout(key) ?? AS_IS);
  const keys = useMemo(() => keysOf(columns), [columns]);
  const { cols, pinned } = useMemo(() => arrange(keys, layout), [keys, layout]);
  const set = (next: Layout) => {
    setLayout(next);
    desk.setLayout(key, isAsIs(next) ? null : next);
  };
  const items = (col: number): MenuItem[] => {
    const one = keys[cols[col]!]!;
    return [
      { text: col < pinned ? "Let it move with the others" : "Keep it at the left", onPick: () => set(pin(layout, one)) },
      ...(col > 0 ? [{ text: "Move left", onPick: () => set(move(keys, layout, col, col - 1)) }] : []),
      ...(col < cols.length - 1 ? [{ text: "Move right", onPick: () => set(move(keys, layout, col, col + 1)) }] : []),
      { text: "Hide this column", onPick: () => (hide(keys, layout, one) ? set(hide(keys, layout, one)!) : say("This is the last column that is shown. Show another one first.", "bad")) },
      ...(isAsIs(layout) ? [] : [{ text: "All columns as they were", onPick: () => set(AS_IS) }]),
    ];
  };
  return { keys, cols, pinned, items, set, layout, onMove: (from: number, to: number) => set(move(keys, layout, from, to)) };
}

/** Which columns are shown. */
export function ColumnsButton({ of: { keys, cols, set, layout } }: { of: ReturnType<typeof useColumns> }) {
  const button = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const hidden = keys.length - cols.length;
  // Two with the same name are told apart by a number.
  const names = keys.map((k) => k.replace("\n", " "));
  return (
    <span ref={button}>
      <Button look="quiet" className={SMALL} disabled={keys.length < 2} title="Which columns are shown" onClick={() => setOpen(true)}>
        {hidden > 0 ? <span className="text-accent">{countText(hidden, "column")} hidden</span> : "Columns"}
      </Button>
      {open && button.current && (
        <TickList
          label="Columns that are shown"
          names={names}
          ticked={cols.map((c) => names[c]!)}
          at={button.current}
          say={(n) => `${n} of ${names.length} shown`}
          onClose={(ticked) => {
            setOpen(false);
            if (ticked && ticked.length > 0) set({ ...layout, hidden: keys.filter((_, i) => !ticked.includes(names[i]!)) });
          }}
        />
      )}
    </span>
  );
}
