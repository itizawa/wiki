/**
 * 値がオブジェクト（配列と null は除く）か。外から来た値（API の返事や `JSON.parse` の結果。型は `unknown`）の項目を読む前に確かめる。
 * 項目の値は `unknown` のままなので、使う前に項目ごとに型を確かめる。項目が多い・入れ子になっているときは、代わりに zod を使う。
 */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
