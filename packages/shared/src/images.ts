/**
 * アップロードした画像。保存先（Cloudflare R2）の名前はランダムで、`/images/{name}` で配る。
 * 管理画面と公開サイトのどちらのオリジンでも同じパスで見られるので、本文には相対パスで書く。
 * 認証はしない（非公開・限定公開のページに貼った画像も、URL を知っていれば見られる）。
 */

/** 1枚の上限（バイト） */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** 受け付ける形式と拡張子。SVG はスクリプトを含められるので受け付けない */
export const IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;
export type ImageType = keyof typeof IMAGE_TYPES;

/** 画面に出す上限の説明 */
export const IMAGE_LIMIT_LABEL = "PNG・JPEG・WebP・GIF、5MB まで";

/**
 * 画像の名前（ランダムな24文字、分かれば `-{幅}x{高さ}`、拡張子）の正規表現。前後の区切りは付けていない。
 * 幅と高さは、公開サイトが画像を読み込む前に場所を空けておくのに使う（入れる前に作った画像と、大きさが分からない画像には無い）。
 * 本文などの文字列の中から名前を拾うとき（参照されていない画像の掃除）にも、同じ形を使う
 */
export const IMAGE_NAME_PATTERN = "[0-9a-z]{24}(?:-[0-9]{1,5}x[0-9]{1,5})?\\.(?:png|jpg|webp|gif)";

/** 本文に書く画像のパス */
const IMAGE_PATH = new RegExp(`^/images/(${IMAGE_NAME_PATTERN})$`);

/** `/images/{name}` なら name を返す。 */
export function imageNameFromPath(path: string): string | null {
  return IMAGE_PATH.exec(path)?.[1] ?? null;
}

/** 名前（拡張子）から形式を返す。 */
export function imageTypeOfName(name: string): ImageType | null {
  const ext = name.slice(name.lastIndexOf(".") + 1);
  const found = Object.entries(IMAGE_TYPES).find(([, e]) => e === ext);
  return found ? (found[0] as ImageType) : null;
}

const startsWith = (bytes: Uint8Array, sig: number[], offset = 0) => sig.every((b, i) => bytes[offset + i] === b);

/**
 * 中身の先頭から形式を判定する（送られてきた Content-Type やファイル名は信じない）。
 * 受け付けない形式なら null。
 */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
  // RIFF....WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/** 画像の大きさ（ピクセル） */
export type ImageSize = { width: number; height: number };

/** 本文に書いた画像のパス（`/images/{id}-{幅}x{高さ}.{拡張子}`）から大きさを返す。入っていなければ null */
export function imageSizeFromPath(path: string): ImageSize | null {
  const m = /-(\d+)x(\d+)\./.exec(imageNameFromPath(path) ?? "");
  const size = m && { width: Number(m[1]), height: Number(m[2]) };
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * 画像の中身のヘッダーから、表示するときの大きさを読む。読めなければ null。
 * 撮った向き（Exif）で縦横が入れ替わることがある JPEG・WebP は、間違った大きさを返さないよう null にする。
 */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: ImageSize | null = null;
  try {
    switch (sniffImageType(bytes)) {
      case "image/png":
        size = { width: view.getUint32(16), height: view.getUint32(20) };
        break;
      case "image/gif":
        size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
        break;
      case "image/webp":
        size = webpSize(bytes, view);
        break;
      case "image/jpeg":
        size = jpegSize(bytes, view);
        break;
    }
  } catch (err) {
    // 途中で切れたファイル（DataView の範囲の外）
    if (!(err instanceof RangeError)) throw err;
  }
  return size && size.width > 0 && size.height > 0 && size.width <= 99_999 && size.height <= 99_999 ? size : null;
}

const ascii = (bytes: Uint8Array, offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));

function webpSize(bytes: Uint8Array, view: DataView): ImageSize | null {
  switch (ascii(bytes, 12, 4)) {
    case "VP8 ":
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    case "VP8L": {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X": {
      const EXIF = 0x08;
      if (view.getUint8(20) & EXIF) return null;
      return { width: (view.getUint32(24, true) & 0xffffff) + 1, height: (view.getUint32(26, true) >>> 8) + 1 };
    }
    default:
      return null;
  }
}

function jpegSize(bytes: Uint8Array, view: DataView): ImageSize | null {
  let at = 2;
  while (view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    // 区切りの前の詰め物
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xe1 && ascii(bytes, at + 4, 4) === "Exif") return null;
    // SOF0〜SOF15（DHT・JPG・DAC を除く）に大きさが入っている
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** 新しい画像の名前。推測できないよう、ランダムな24文字（約124bit）にする。大きさが分かれば、名前に入れる */
export function newImageName(type: ImageType, size: ImageSize | null = null): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let id = "";
  for (const b of bytes) id += alphabet[b % 36];
  return `${id}${size ? `-${size.width}x${size.height}` : ""}.${IMAGE_TYPES[type]}`;
}
