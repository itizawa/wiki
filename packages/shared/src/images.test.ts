import { describe, expect, it } from "vitest";
import { imageNameFromPath, imageSizeFromPath, imageTypeOfName, newImageName, readImageSize, sniffImageType } from "./images";

const bytes = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("images", () => {
  it("tells the type from the content, not the name", () => {
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode("GIF89a..."))).toBe("image/gif");
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });

  it("needs the whole signature", () => {
    const of = (s: string) => sniffImageType(new TextEncoder().encode(s));
    expect(of("GIF87a...")).toBe("image/gif");
    for (const bad of ["GIF88a...", "GIF89b...", "XXXX9a...", "RIFF\0\0\0\0WAVEfmt ", "XXXX\0\0\0\0WEBPVP8 "]) expect(of(bad), bad).toBeNull();
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(sniffImageType(bytes(0xff, 0xd8))).toBeNull();
  });

  it("makes random names that the image path accepts", () => {
    const name = newImageName("image/jpeg");
    expect(name).toMatch(/^[0-9a-z]{24}\.jpg$/);
    expect(newImageName("image/jpeg")).not.toBe(name);
    expect(imageNameFromPath(`/images/${name}`)).toBe(name);
    expect(imageTypeOfName(name)).toBe("image/jpeg");
    expect(imageNameFromPath("/images/../secret.png")).toBeNull();
    expect(imageNameFromPath(`/images/${name.replace(".jpg", ".svg")}`)).toBeNull();
  });

  it("puts the size in the name, and reads it back from the path", () => {
    const name = newImageName("image/webp", { width: 1600, height: 900 });
    expect(name).toMatch(/^[0-9a-z]{24}-1600x900\.webp$/);
    expect(imageNameFromPath(`/images/${name}`)).toBe(name);
    expect(imageTypeOfName(name)).toBe("image/webp");
    expect(imageSizeFromPath(`/images/${name}`)).toEqual({ width: 1600, height: 900 });
    // 大きさの無い名前（前からある画像）と、置き場所の外のパス
    expect(imageSizeFromPath(`/images/${newImageName("image/png")}`)).toBeNull();
    expect(imageSizeFromPath("https://example.com/a-10x10.png")).toBeNull();
    // 0 は大きさとして使わない
    expect(imageSizeFromPath(`/images/${newImageName("image/webp", { width: 0, height: 900 })}`)).toBeNull();
    expect(imageSizeFromPath(`/images/${newImageName("image/webp", { width: 1600, height: 0 })}`)).toBeNull();
  });

  it("reads the size from the header", () => {
    const of = (length: number, set: (v: DataView) => void, ...head: (string | number[])[]) => {
      const b = new Uint8Array(length);
      b.set(head.flatMap((h) => (typeof h === "string" ? [...new TextEncoder().encode(h)] : h)));
      set(new DataView(b.buffer));
      return b;
    };
    const png = of(24, (v) => (v.setUint32(16, 640), v.setUint32(20, 480)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(readImageSize(png)).toEqual({ width: 640, height: 480 });
    expect(readImageSize(of(10, (v) => (v.setUint16(6, 320, true), v.setUint16(8, 200, true)), "GIF89a"))).toEqual({ width: 320, height: 200 });
    const webp = (kind: string, set: (v: DataView) => void) => of(32, set, "RIFF", [0, 0, 0, 0], "WEBP", kind);
    expect(readImageSize(webp("VP8 ", (v) => (v.setUint16(26, 800, true), v.setUint16(28, 600, true))))).toEqual({ width: 800, height: 600 });
    expect(readImageSize(webp("VP8L", (v) => v.setUint32(21, (800 - 1) | ((600 - 1) << 14), true)))).toEqual({ width: 800, height: 600 });
    const extended = (flags: number) => webp("VP8X", (v) => (v.setUint8(20, flags), v.setUint16(24, 799, true), v.setUint16(27, 599, true)));
    expect(readImageSize(extended(0))).toEqual({ width: 800, height: 600 });
    // 向きの情報（Exif）があると、縦横が入れ替わることがある
    expect(readImageSize(extended(0x08))).toBeNull();

    // 上限（名前に入れられる5桁）ちょうどまで
    const pngOf = (width: number, height: number) => of(24, (v) => (v.setUint32(16, width), v.setUint32(20, height)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(readImageSize(pngOf(99_999, 99_999))).toEqual({ width: 99_999, height: 99_999 });
    for (const [w, h] of [[100_000, 1], [1, 100_000], [0, 1], [1, 0]] as const) expect(readImageSize(pngOf(w, h)), `${w}x${h}`).toBeNull();

    const sof = [0xff, 0xc2, 0, 17, 8, 0x02, 0x58, 0x03, 0x20];
    expect(readImageSize(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, ...sof))).toEqual({ width: 800, height: 600 });
    expect(readImageSize(bytes(0xff, 0xd8, 0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0, ...sof))).toBeNull();
    // Exif ではない APP1（XMP など）、区切りの前の詰め物、SOF と番号の近い DHT は、読み飛ばす
    expect(readImageSize(bytes(0xff, 0xd8, 0xff, 0xe1, 0, 8, 0x68, 0x74, 0x74, 0x70, 0, 0, ...sof))).toEqual({ width: 800, height: 600 });
    expect(readImageSize(bytes(0xff, 0xd8, 0xff, 0xff, 0xff, ...sof))).toEqual({ width: 800, height: 600 });
    expect(readImageSize(bytes(0xff, 0xd8, 0xff, 0xc4, 0, 9, 1, 1, 1, 1, 1, 1, 1, ...sof))).toEqual({ width: 800, height: 600 });
    for (const marker of [0xc0, 0xcf]) expect(readImageSize(bytes(0xff, 0xd8, 0xff, marker, 0, 17, 8, 0x02, 0x58, 0x03, 0x20))).toEqual({ width: 800, height: 600 });
  });

  it("gives up on truncated files and zero sizes", () => {
    expect(readImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
    expect(readImageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBeNull();
    expect(readImageSize(new TextEncoder().encode("GIF89a\0\0\0\0"))).toBeNull();
    expect(readImageSize(new TextEncoder().encode("<svg/>"))).toBeNull();
  });
});
