export interface VersionView {
  /** "0.1.1"; null = it can't be read. */
  now: string | null;
  /** Null = there is none, or nobody could look yet. */
  newer: { version: string; url: string } | null;
  /** `app` = the Mac app, `folder` = started from its folder. */
  runs: "app" | "folder";
  /** The Mac app: one line for Terminal that gets the newest and puts it in its place. */
  install: string | null;
  /** When GitHub last said which one is the newest. */
  checkedAt: string | null;
}

export interface VersionMethods {
  "version.get": { params: Record<string, never>; result: VersionView };
  /** Ask GitHub now. */
  "version.look": { params: Record<string, never>; result: VersionView };
}
