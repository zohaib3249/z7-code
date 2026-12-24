import type { DbStep } from "../../../../shared/database.ts";
import { portAddress, stepText } from "../../logic/database/steps.ts";
import { IconButton } from "../bits.tsx";
import { Icon } from "../icons.tsx";

export const StepList = ({ steps }: { steps: readonly DbStep[] }) => (
  <ol aria-label="Steps" className="flex flex-col gap-1 text-sm">
    {steps.map((s) => (
      <li key={s.id} aria-current={s.state === "now" ? "step" : undefined} className={`flex items-center gap-2 ${s.state === "failed" ? "text-bad" : s.state === "done" ? "text-quiet" : ""}`}>
        <span className="flex size-4 shrink-0 items-center justify-center">{s.state === "now" ? <span className="size-1.5 animate-pulse rounded-full bg-accent" /> : <Icon name={s.state === "done" ? "check" : "close"} size={13} />}</span>
        {stepText(s)}
      </li>
    ))}
  </ol>
);

/** For DBeaver, psql and the like. */
export const PortLine = ({ port, onCopied }: { port: number; onCopied: () => void }) => (
  <span className="flex flex-wrap items-center gap-x-1.5 text-sm">
    Also reachable on this computer at <span className="font-mono text-xs">{portAddress(port)}</span>
    <IconButton icon="artifact" label="Copy this address" className="size-7!" onClick={() => void navigator.clipboard.writeText(portAddress(port)).then(onCopied)} />
    <span className="text-quiet">while connected, with the user and password of the database.</span>
  </span>
);
