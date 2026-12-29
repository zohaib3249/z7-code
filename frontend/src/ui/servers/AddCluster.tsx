import { useState } from "react";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Line } from "../database/ConnectionForm.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What kubectl knows is in the list by itself; this is for a cluster of AWS it does not know yet. */
export function AddCluster({ client, onAdded, onClose }: { client: WsClient; onAdded: (context: string) => void; onClose: () => void }) {
  const profiles = useAnswer(client, "cluster.profiles", {}, []);
  const [profile, setProfile] = useState("");
  const [region, setRegion] = useState("");
  const [name, setName] = useState("");
  const once = useOnce();
  return (
    <Dialog title="Add a cluster of AWS" onClose={onClose}>
      <form className="flex flex-col gap-3.5 p-4" onSubmit={(e) => (e.preventDefault(), once.run(async () => onAdded((await client.request("cluster.add", { profile: profile || null, region: region.trim(), name: name.trim() })).context)))}>
        <p className="text-sm text-quiet">Clusters that kubectl on this computer knows are in the list already. Another one is looked up at AWS and kept in the app’s own settings; those of kubectl stay as they are.</p>
        <Line label="AWS profile" hint={profiles.error}>
          <Select aria-label="AWS profile" className="max-w-64" value={profile} options={[{ value: "", label: "The usual one" }, ...(profiles.data?.profiles ?? []).map((p) => ({ value: p, label: p }))]} onPick={setProfile} />
        </Line>
        <Line label="Region"><TextField aria-label="Region" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="eu-central-1" spellCheck={false} autoComplete="off" className="font-mono text-sm!" /></Line>
        <Line label="Cluster name"><TextField aria-label="Cluster name" value={name} onChange={(e) => setName(e.target.value)} placeholder="shop" spellCheck={false} autoComplete="off" className="font-mono text-sm!" /></Line>
        <ErrorText>{once.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={once.busy || region.trim() === "" || name.trim() === ""}>{once.busy ? "Looking it up…" : "Add it"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
