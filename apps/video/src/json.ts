/**
 * オブジェクト（配列と null は除く）か。`JSON.parse` の結果と API の応答（unknown）の項目を読む前に確かめる。
 * 項目の値は unknown のままなので、使う前に項目ごとに確かめる（依存を持たないので、zod は使わない）。
 */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
