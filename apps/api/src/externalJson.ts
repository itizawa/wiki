import { z } from "zod";

/**
 * 外のサービスの返事を zod で確かめるときの、任意の項目。無いときと null のときは undefined にそろえ、あるのに型が違うときは失敗にする
 * （型の違う数字を 0 と読み替えて、それらしい画面を出し続けないため）。
 */
export const maybe = <S extends z.ZodType>(schema: S) => schema.nullish().transform((value) => value ?? undefined);

/** 応答の本文を JSON として読む。JSON でなければ null（中身は `unknown` のまま返すので、使う前に確かめる） */
export async function jsonOrNull(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}
