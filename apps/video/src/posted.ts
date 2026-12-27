/**
 * 投稿済みの印（posted.json）。同じ runId で二重に投稿しないために、Actions のキャッシュに残す。
 *
 * 公開リポジトリのキャッシュは、フォークの PR の実行からも読める（既定のブランチのキャッシュは、どの PR からも復元できる）。
 * 限定公開の動画の URL をそのまま置かないよう、暗号にして書く。鍵は、Actions のシークレット ROUTINE_RECORD_TOKEN から作る。
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export type Posted = { videoId: string; videoUrl: string };

export class PostedError extends Error {}

const keyOf = (secret: string, salt: Buffer): Buffer => Buffer.from(hkdfSync("sha256", secret, salt, "wiki-video-posted", 32));

/** 暗号にして、ファイルに書く文字列にする */
export function sealPosted(posted: Posted, secret: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOf(secret, salt), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(posted), "utf8"), cipher.final()]);
  const b64 = (b: Buffer) => b.toString("base64");
  return JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) });
}

/** {@link sealPosted} で書いたものを読む。鍵が違う・壊れているときは PostedError（中身はメッセージに入れない） */
export function openPosted(text: string, secret: string): Posted {
  try {
    const sealed = JSON.parse(text) as Record<"salt" | "iv" | "tag" | "data", string>;
    const bytes = (name: "salt" | "iv" | "tag" | "data") => Buffer.from(sealed[name], "base64");
    const decipher = createDecipheriv("aes-256-gcm", keyOf(secret, bytes("salt")), bytes("iv"), { authTagLength: 16 });
    decipher.setAuthTag(bytes("tag"));
    return JSON.parse(Buffer.concat([decipher.update(bytes("data")), decipher.final()]).toString("utf8")) as Posted;
  } catch {
    throw new PostedError("投稿済みの印（posted.json）を読めない（シークレット ROUTINE_RECORD_TOKEN を、投稿のあとで変えていないか確かめる）");
  }
}
