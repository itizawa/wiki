import { afterEach, describe, expect, it, vi } from "vitest";
import { isAnimatedPng, shrinkImage, shrunkSize, SHRINK_MIN_BYTES } from "./shrinkImage";

describe("shrunkSize", () => {
  it("幅だけを上限まで縮め、縦横比を保つ。小さい画像は引き伸ばさない", () => {
    expect(shrunkSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
    expect(shrunkSize(1000, 8000)).toEqual({ width: 1000, height: 8000 });
    expect(shrunkSize(300, 200)).toEqual({ width: 300, height: 200 });
  });
  it("canvas や WebP で扱えない大きさは null", () => {
    expect(shrunkSize(100, 20_000)).toBeNull();
    expect(shrunkSize(2000, 9000)).toBeNull();
  });
});

const chunk = (type: string, size = 0) => [0, 0, 0, size, ...new TextEncoder().encode(type), ...new Array(size + 4).fill(0)];
const png = (...chunks: number[][]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunks.flat()]);

it("動く PNG を見分ける", () => {
  expect(isAnimatedPng(png(chunk("IHDR", 13), chunk("acTL", 8), chunk("IDAT", 4)))).toBe(true);
  expect(isAnimatedPng(png(chunk("IHDR", 13), chunk("IDAT", 4), chunk("IEND")))).toBe(false);
});

describe("shrinkImage", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const big = new Uint8Array(SHRINK_MIN_BYTES);
  /** ブラウザの代わり。`types` は書き出せる形式で、ほかの形式を頼むと PNG が返る */
  const browser = (types: string[], outBytes: number) => {
    const createImageBitmap = vi.fn(async () => ({ width: 4000, height: 3000, close() {} }));
    vi.stubGlobal("createImageBitmap", createImageBitmap);
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob([new Uint8Array(outBytes)], { type: types.includes(type) ? type : "image/png" })),
      }),
    });
    return createImageBitmap;
  };

  it("大きな PNG・JPEG は WebP にする", async () => {
    browser(["image/webp"], 100);
    expect(await shrinkImage(new Blob([big], { type: "image/png" }))).toMatchObject({ type: "image/webp", size: 100 });
  });
  it("GIF・WebP と小さいファイルは、開きもせずそのまま返す", async () => {
    const opened = browser(["image/webp"], 1);
    for (const file of [new Blob([big], { type: "image/gif" }), new Blob([big], { type: "image/webp" }), new Blob(["x"], { type: "image/png" })]) {
      expect(await shrinkImage(file)).toBe(file);
    }
    expect(opened).not.toHaveBeenCalled();
  });
  it("WebP を書き出せないブラウザでは、JPEG は JPEG のまま縮め、PNG はそのまま返す", async () => {
    browser(["image/jpeg"], 100);
    expect(await shrinkImage(new Blob([big], { type: "image/jpeg" }))).toMatchObject({ type: "image/jpeg", size: 100 });
    const file = new Blob([big], { type: "image/png" });
    expect(await shrinkImage(file)).toBe(file);
  });
  it("小さくならない・画像を開けないときは、もとのファイルを返す", async () => {
    const file = new Blob([big], { type: "image/jpeg" });
    browser(["image/webp"], big.length);
    expect(await shrinkImage(file)).toBe(file);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("createImageBitmap", async () => Promise.reject(new Error("broken")));
    expect(await shrinkImage(file)).toBe(file);
  });
});
