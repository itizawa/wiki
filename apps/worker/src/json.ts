/**
 * API の応答と KV の値を、使う前に確かめる小さな型ガード。
 * このワーカーは依存を持たない（zod を入れない）ので、要る分だけをここに置く。
 */

/** オブジェクト（配列と null は除く）か。項目の値は unknown のままなので、使う前に項目ごとに確かめる */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** どの要素も guard を通る配列か */
export const isListOf = <T>(v: unknown, guard: (x: unknown) => x is T): v is T[] => Array.isArray(v) && v.every((x) => guard(x));

/** `{"at":"<ISO の時刻>"}`（やることがある印）の時刻。読めなければ null */
export function markTime(value: string): number | null {
  try {
    const mark: unknown = JSON.parse(value);
    if (!isRecord(mark) || typeof mark.at !== "string") return null;
    const at = Date.parse(mark.at);
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}
