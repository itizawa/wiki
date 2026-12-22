/** これより幅の広い画像は、この幅まで縮める。公開サイトの本文の幅（高精細の画面では2倍）と、拡大表示に足りる大きさ */
export const SHRINK_MAX_WIDTH = 2000;
/** これより小さいファイルは、そのまま送る（減る量が少なく、画質だけが落ちる） */
export const SHRINK_MIN_BYTES = 200 * 1024;
const QUALITY = 0.85;
/** WebP の1辺の上限と、スマホの Safari で描ける canvas の面積の上限。超えるものは、そのまま送る */
const MAX_SIDE = 16_383;
const MAX_AREA = 16_777_216;

/** 縮めたあとの大きさ。縦長のスクリーンショットの文字を潰さないよう、幅だけで決める。扱えない大きさなら null */
export function shrunkSize(width: number, height: number): { width: number; height: number } | null {
  const scale = Math.min(1, SHRINK_MAX_WIDTH / width);
  const size = { width: Math.round(width * scale), height: Math.max(1, Math.round(height * scale)) };
  return size.height > MAX_SIDE || size.width * size.height > MAX_AREA ? null : size;
}

/** 動く PNG（APNG）か。画像データ（IDAT）より前に acTL のチャンクがある */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.byteLength; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === "acTL") return true;
    if (type === "IDAT") return false;
  }
  return false;
}

/**
 * アップロードする前に、写真やスクリーンショット（PNG・JPEG）を縮めて WebP にする。
 * 動くかもしれない GIF・WebP・APNG と、小さいファイルは触らない。縮められない・小さくならないときは、もとのファイルを返す
 * （軽くするのは最適化なので、失敗でアップロードを止めない）。
 */
export async function shrinkImage(file: Blob): Promise<Blob> {
  if ((file.type !== "image/png" && file.type !== "image/jpeg") || file.size < SHRINK_MIN_BYTES) return file;
  try {
    if (file.type === "image/png" && isAnimatedPng(new Uint8Array(await file.arrayBuffer()))) return file;
    // 撮った向き（Exif）は、ここで画素に反映される
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const size = shrunkSize(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!size || !context) return file;
      Object.assign(canvas, size);
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
      let shrunk = await encode("image/webp");
      // WebP を書き出せないブラウザは PNG を返す。写真なら JPEG で書き直す（PNG は透過があるかもしれないので、そのまま送る）
      if (shrunk?.type !== "image/webp") shrunk = file.type === "image/jpeg" ? await encode("image/jpeg") : null;
      return shrunk && shrunk.size < file.size ? shrunk : file;
    } finally {
      bitmap.close();
    }
  } catch (err) {
    console.warn("image was not shrunk", err);
    return file;
  }
}
