import { describe, expect, it } from "vitest";
import { audioIdsInBody, audioTypeOfName, formatBytes, audioMarkdown, audioStart, matchAudio, audioIdOfObjectName, audioObjectName, durationMsOf, formatDuration, type PageAudio, pageAudioSchema, sniffAudioType } from "./audio";

const pad = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const text = (s: string) => new TextEncoder().encode(`${s}\0\0\0\0\0\0\0\0`);

describe("audio", () => {
  it("tells the type from the content", () => {
    expect(sniffAudioType(pad(0x1a, 0x45, 0xdf, 0xa3))).toBe("audio/webm");
    expect(sniffAudioType(text("\0\0\0\x20ftypM4A "))).toBe("audio/mp4");
    expect(sniffAudioType(text("RIFF\0\0\0\0WAVEfmt "))).toBe("audio/wav");
    expect(sniffAudioType(text("ID3\x04"))).toBe("audio/mpeg");
    expect(sniffAudioType(pad(0xff, 0xfb, 0x90))).toBe("audio/mpeg");
  });

  it("refuses anything else", () => {
    expect(sniffAudioType(new Uint8Array())).toBeNull();
    expect(sniffAudioType(text("OggS"))).toBeNull();
    expect(sniffAudioType(text("RIFF\0\0\0\0WEBPVP8 "))).toBeNull();
    // AAC（ADTS）は MP3 ではない
    expect(sniffAudioType(pad(0xff, 0xf1, 0x50))).toBeNull();
    expect(sniffAudioType(new TextEncoder().encode("<svg/>"))).toBeNull();
  });

  it("needs every byte of a signature, not just some of them", () => {
    for (const at of [0, 1, 2, 3]) {
      const webm = pad(0x1a, 0x45, 0xdf, 0xa3);
      webm[at] = 0;
      expect(sniffAudioType(webm), `byte ${at}`).toBeNull();
    }
    expect(sniffAudioType(text("XXXX\0\0\0\0WAVEfmt "))).toBeNull();
    // MP3：同期の11bitがそろっていない（1つめ・2つめ）、版が予約（3つめ）
    for (const [b0, b1] of [[0xfe, 0xfb], [0xff, 0x7b], [0xff, 0xeb]] as const) {
      expect(sniffAudioType(pad(b0, b1, 0x90)), `${b0} ${b1}`).toBeNull();
    }
  });

  it("names objects after the row id", () => {
    const id = "123e4567-e89b-42d3-a456-426614174000";
    expect(audioObjectName(id, "audio/mp4")).toBe(`${id}.m4a`);
    expect(audioIdOfObjectName(`${id}.m4a`)).toBe(id);
    expect(audioIdOfObjectName("abc.png")).toBeNull();
    // 前後に何か付いた名前は、置き場所の外を指しうるので受けない
    expect(audioIdOfObjectName(`../${id}.m4a`)).toBeNull();
    expect(audioIdOfObjectName(`${id}.m4a/x`)).toBeNull();
    expect(audioIdOfObjectName(`${id}.exe`)).toBeNull();
  });

  it("tells the type from the extension, and gives up on others", () => {
    expect(audioTypeOfName("a.webm")).toBe("audio/webm");
    expect(audioTypeOfName("a.b.m4a")).toBe("audio/mp4");
    expect(audioTypeOfName("a.png")).toBeNull();
    expect(audioTypeOfName("a")).toBeNull();
  });

  it("reads durations", () => {
    expect(durationMsOf("1500.4")).toBe(1500);
    expect(durationMsOf("abc")).toBeNull();
    expect(durationMsOf("")).toBeNull();
    expect(durationMsOf(-1)).toBeNull();
    expect(durationMsOf(Infinity)).toBeNull();
    expect(durationMsOf(0)).toBe(0);
    expect(durationMsOf("  ")).toBeNull();
    expect(durationMsOf(null)).toBeNull();
    // 1日以上は、読み違いとみなす
    expect(durationMsOf(24 * 60 * 60_000 - 1)).toBe(86_399_999);
    expect(durationMsOf(24 * 60 * 60_000)).toBeNull();
    expect(formatDuration(185_000)).toBe("3:05");
    expect(formatDuration(3_723_000)).toBe("1:02:03");
  });

  it("writes sizes in B, KB and MB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3 MB");
  });
});

describe("@audio（本文に音声を置く行）", () => {
  const id = "0b8f3c1e-5a52-4c8e-9d0e-6f3a1c2b7d41";
  it("writes and reads one line", () => {
    expect(audioMarkdown(id)).toBe(`@audio ${id}`);
    expect(matchAudio(`@audio ${id}\n次`)).toEqual({ raw: `@audio ${id}\n`, id });
    expect(matchAudio(`@audio  ${id}  `)?.id).toBe(id);
  });
  it("is not a line when the id is not a uuid or text follows", () => {
    expect(matchAudio("@audio")).toBeNull();
    expect(matchAudio("@audio abc")).toBeNull();
    expect(matchAudio(`@audio ${id} 続き`)).toBeNull();
    expect(matchAudio(`文 @audio ${id}`)).toBeNull();
    expect(audioStart(`前\n\n@audio ${id}\n`)).toBe(3);
    expect(audioStart("@audio abc")).toBe(-1);
  });
  it("collects the ids in the body but not in code blocks", () => {
    const other = "11111111-2222-4333-8444-555555555555";
    expect(audioIdsInBody(`a\n\n@audio ${id}\n\n\`\`\`\n@audio ${other}\n\`\`\`\n\n@audio ${other}`)).toEqual([id, other]);
    expect(audioIdsInBody("本文だけ")).toEqual([]);
  });
});

describe("pageAudioSchema", () => {
  it("accepts an attached audio, and refuses other shapes", () => {
    const audio: PageAudio = { id: "a1", name: "録音.webm", contentType: "audio/webm", bytes: 10, durationMs: null, createdAt: "2026-10-01T00:00:00.000Z", createdByName: null };
    expect(pageAudioSchema.parse(audio)).toEqual(audio);
    for (const broken of [null, {}, { ...audio, id: undefined }, { ...audio, contentType: "image/png" }, { ...audio, contentType: "toString" }, { ...audio, bytes: "10" }]) {
      expect(pageAudioSchema.safeParse(broken).success).toBe(false);
    }
  });
});
