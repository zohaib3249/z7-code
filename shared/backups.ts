/** `before` = what was replaced when the user went back to an older one. */
export type BackupKind = "day" | "before";
export interface BackupRow {
  name: string;
  kind: BackupKind;
  at: string;
  bytes: number;
}
export interface BackupsView {
  /** Newest first. */
  copies: BackupRow[];
  /** The one that is put back at the next start. */
  next: string | null;
  /** What happened at the last start, until the user read it. */
  told: string | null;
  /** Why the last copy could not be made. */
  problem: string | null;
}

export interface BackupMethods {
  "backups.get": { params: Record<string, never>; result: BackupsView };
  /** One now, also when there is one of today. */
  "backups.make": { params: Record<string, never>; result: Record<string, never> };
  /** At the next start. */
  "backups.restore": { params: { name: string }; result: Record<string, never> };
  /** `next` = don't put one back after all. `told` = it was read. */
  "backups.forget": { params: { what: "next" | "told" }; result: Record<string, never> };
}
