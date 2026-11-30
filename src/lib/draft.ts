import { useCallback, useState } from "react";

const drafts = new Map<string, unknown>();

/** Form state that survives navigating between pages. */
export function useDraft<T extends object>(key: string, initial: T): [T, (patch: Partial<T>) => void] {
  const [value, setValue] = useState<T>(() => (drafts.get(key) as T | undefined) ?? initial);
  const patch = useCallback(
    (change: Partial<T>) => {
      setValue((prev) => {
        const next = { ...prev, ...change };
        drafts.set(key, next);
        return next;
      });
    },
    [key],
  );
  return [value, patch];
}

export function clearDrafts(): void {
  drafts.clear();
}
