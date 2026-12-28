import type { ReactNode } from "react";
import { Button, Dialog, ErrorText } from "./bits.tsx";
import { useAction } from "./hooks.ts";

/** The one way to ask before something goes away. The text says what really happens. `look` = "main" when nothing is lost. */
export function Confirm({ title, yes, work, then, onClose, look = "bad", disabled = false, children }: { title: string; yes: string; work: () => Promise<unknown>; then?: () => void; onClose: () => void; look?: "bad" | "main"; disabled?: boolean; children: ReactNode }) {
  const action = useAction({ again: true });
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="flex flex-col gap-4 overflow-y-auto p-4">
        <div className="[overflow-wrap:anywhere]">{children}</div>
        <ErrorText>{action.error}</ErrorText>
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            look={look}
            disabled={disabled || action.phase !== "ready"}
            onClick={() =>
              void action.run(async () => {
                await work();
                then?.();
                onClose();
              })
            }
          >
            {action.phase === "ready" ? yes : "One moment…"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
