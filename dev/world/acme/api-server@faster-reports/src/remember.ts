const kept = new Map<string, { until: number; value: unknown }>();

/** Gives the same answer again until its time is over. */
export async function remembered<T>(key: string, ms: number, make: () => Promise<T>): Promise<T> {
  const old = kept.get(key);
  if (old && old.until > Date.now()) return old.value as T;
  const value = await make();
  kept.set(key, { until: Date.now() + ms, value });
  return value;
}
