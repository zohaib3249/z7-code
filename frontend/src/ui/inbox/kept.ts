import { useState } from "react";

/** What was typed or ticked and not sent yet, kept in this tab. Use a `key` on the component for another subject. */
export function useKept<T>(key: string, first: T): [T, (value: T) => void, () => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = sessionStorage.getItem(key);
      return saved === null ? first : (JSON.parse(saved) as T);
    } catch {
      return first;
    }
  });
  const keep = (next: T) => {
    setValue(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      // full or not allowed: it lives until the page is left
    }
  };
  const forget = () => {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // nothing was kept
    }
  };
  return [value, keep, forget];
}
