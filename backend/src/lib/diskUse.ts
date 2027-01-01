import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Bytes the files in a folder take, as `du` counts them, for where there is no `du` (Windows). Links are not followed and
 * a file with several names counts once. Folders by these names, at any depth, and these paths are left out. What can't
 * be read, or went away meanwhile, counts nothing.
 */
export async function bytesIn(folder: string, { skipNames = [], skipPaths = [], signal }: { skipNames?: readonly string[]; skipPaths?: readonly string[]; signal?: AbortSignal | undefined } = {}): Promise<number> {
  const seen = new Set<string>();
  const names = new Set(skipNames);
  const paths = new Set(skipPaths);
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    if (signal?.aborted) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const folders: string[] = [];
    await Promise.all(
      entries.map(async (e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) {
          if (!names.has(e.name) && !paths.has(path)) folders.push(path);
          return;
        }
        if (!e.isFile()) return;
        try {
          const s = await lstat(path);
          if (s.nlink > 1 && s.ino !== 0) {
            const id = `${s.dev}:${s.ino}`;
            if (seen.has(id)) return;
            seen.add(id);
          }
          total += s.size;
        } catch {
          // gone meanwhile
        }
      }),
    );
    // One folder after the other: a folder with many thousands of files would open too many at once otherwise.
    for (const f of folders) await walk(f);
  };
  if (!paths.has(folder)) await walk(folder);
  return total;
}
