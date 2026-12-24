import { HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, ErrorText, Link } from "./bits.tsx";
import { useAction, useAnswer } from "./hooks.ts";

/** On every page, only while this computer keeps agents from working. */
export function ComputerLine({ client, told }: { client: WsClient; /** This page says itself why all agents are stopped. */ told: boolean }) {
  const line = useAnswer(client, "computer.get", {}, ["computer", "limits", "settings"]).data?.line;
  const go = useAction({ again: true });
  return (
    <div role="status">
      {line && !(told && line.holds) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-card px-4 py-2 text-sm">
          <p className="min-w-0 flex-[1_1_260px]">
            {line.text}{" "}
            <Link href={line.holds ? HREF.limits : HREF.computer} className="whitespace-nowrap text-accent hover:underline">
              {line.holds ? "Open Limits" : "Open Settings"}
            </Link>
          </p>
          <ErrorText>{go.error}</ErrorText>
          {line.past === "memory" && (
            <Button disabled={go.phase !== "ready"} onClick={() => void go.run(() => client.request("computer.startAnyway", {}))}>
              Start them anyway
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
