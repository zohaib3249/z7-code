/** What Google lets one download for an app on a computer. "web" = it is for a website, null = it is another file. */
export function readGoogleFile(text: string): { clientId: string; secret: string } | "web" | null {
  try {
    const { installed, web } = JSON.parse(text) as Record<string, { client_id?: unknown; client_secret?: unknown } | undefined>;
    if (typeof installed?.client_id === "string" && typeof installed.client_secret === "string") return { clientId: installed.client_id, secret: installed.client_secret };
    return web ? "web" : null;
  } catch {
    return null;
  }
}
