import { useCallback, useState } from "react";

export const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
export const isNumber = (v: unknown): v is number => typeof v === "number";
export const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** 残してあった値（JSON）を読む。無い・JSON として読めない・`isValid` を通らない（前の版の画面が残した、別の形の値など）ときは initial */
export function readStored<T>(raw: string | null, initial: T, isValid: (v: unknown) => v is T): T {
  if (raw === null) return initial;
  try {
    const value: unknown = JSON.parse(raw);
    return isValid(value) ? value : initial;
  } catch {
    return initial;
  }
}

/** localStorage に残す画面の状態（サイドバーの開閉など）。保存できない環境では、その場かぎりの状態として動く。`isValid` は、残してあった値を確かめる */
export function usePersistentState<T>(key: string, initial: T, isValid: (v: unknown) => v is T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      return readStored(localStorage.getItem(key), initial, isValid);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // 保存できなくても表示は続ける
      }
    },
    [key],
  );
  return [value, set];
}
