import type { ReactNode } from "react";
import type { ServerOverview } from "../../../../shared/servers.ts";
import { longText, memoryText, percent } from "../../logic/servers/view.ts";
import { Dot, Meter } from "./parts.tsx";

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <h2 className="px-1 text-sm font-medium">{title}</h2>
    <div className="rows">{children}</div>
  </section>
);
const Use = ({ name, value, text }: { name: string; value: number; text: string }) => (
  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-2.5 text-sm">
    <span className="truncate">{name}</span>
    <span className="text-quiet tabular-nums">
      {text} <span className={`ml-2 inline-block w-9 text-right ${value >= 90 ? "text-bad" : "text-ink"}`}>{value}%</span>
    </span>
    <span className="col-span-2">
      <Meter value={value} label={name} />
    </span>
  </div>
);
const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
    <span className="shrink-0 text-quiet">{name}</span>
    <span className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</span>
  </div>
);

export function Overview({ of, onApp }: { of: ServerOverview; onApp: (key: string) => void }) {
  const { system, memory, load, cpus } = of;
  const failed = of.apps.filter((a) => a.state === "failed");
  const running = of.apps.filter((a) => a.state === "on" && !a.plain);
  const outside = [...new Set(of.ports.filter((p) => p.outside).map((p) => p.port))].sort((a, b) => a - b);
  const busy = [...of.processes].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0)).slice(0, 5);
  const app = (a: (typeof of.apps)[number]) => (
    <div key={`${a.kind}/${a.id}`}>
      <button type="button" onClick={() => onApp(`${a.kind}/${a.id}`)} className="flex min-h-9 items-center gap-2.5 text-left text-sm hover:bg-raised">
        <Dot tone={a.state === "failed" ? "bad" : "good"} />
        <span className="min-w-0 flex-1 truncate">
          {a.name} <span className="text-quiet">{a.about}</span>
        </span>
        <span className={a.state === "failed" ? "text-bad" : "text-quiet tabular-nums"}>{a.state === "failed" ? "Failed" : a.memory === null ? "" : memoryText(a.memory)}</span>
      </button>
    </div>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-5 p-4 lg:grid-cols-2">
        {failed.length > 0 && (
          <div className="lg:col-span-2">
            <Part title="Needs a look">{failed.map(app)}</Part>
          </div>
        )}
        <Part title="In use">
          {of.cpu !== null && <Use name="Processor" value={Math.round(of.cpu)} text={[cpus !== null && `${cpus} ${cpus === 1 ? "core" : "cores"}`, load && `load ${load.join("  ")}`].filter(Boolean).join(", ")} />}
          {memory && <Use name="Memory" value={percent(memory.used, memory.total)} text={`${memoryText(memory.used)} of ${memoryText(memory.total)}`} />}
          {memory && memory.swap > 0 && <Use name="Swap" value={percent(memory.swapUsed, memory.swap)} text={`${memoryText(memory.swapUsed)} of ${memoryText(memory.swap)}`} />}
          {of.disks.map((d) => (
            <Use key={d.at} name={`Disk ${d.at}`} value={percent(d.used, d.size)} text={`${memoryText(d.used)} of ${memoryText(d.size)}`} />
          ))}
        </Part>
        <div className="flex flex-col gap-5">
          <Part title="System">
            {system.name && <Fact name="System">{system.name}</Fact>}
            {system.kernel && <Fact name="Kernel">{system.kernel}</Fact>}
            {system.host && <Fact name="Its own name">{system.host}</Fact>}
            {of.cpu === null && load && <Fact name="Load">{load.join("  ")}{cpus !== null && ` on ${cpus} ${cpus === 1 ? "core" : "cores"}`}</Fact>}
            {system.up !== null && <Fact name="Running for">{longText(system.up)}</Fact>}
            <Fact name="Open to others">{outside.length === 0 ? "No ports" : `${outside.length === 1 ? "Port" : "Ports"} ${outside.slice(0, 12).join(", ")}${outside.length > 12 ? ` and ${outside.length - 12} more` : ""}`}</Fact>
          </Part>
          {busy.length > 0 && (
            <Part title="Busiest programs">
              {busy.map((p) => (
                <div key={p.pid} className="flex items-center gap-3 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate" title={p.command}>
                    {p.name} <span className="text-quiet">{p.user}</span>
                  </span>
                  <span className="w-14 text-right text-quiet tabular-nums">{p.cpu === null ? "" : `${Math.round(p.cpu)}%`}</span>
                  <span className="w-16 text-right text-quiet tabular-nums">{p.memory === null ? "" : memoryText(p.memory)}</span>
                </div>
              ))}
            </Part>
          )}
        </div>
        {running.length > 0 && (
          <div className="lg:col-span-2">
            <Part title="Running apps and services">{running.map(app)}</Part>
          </div>
        )}
        {of.notes.map((n) => (
          <p key={n} className="px-1 text-sm text-quiet lg:col-span-2">
            {n}
          </p>
        ))}
      </div>
    </div>
  );
}
