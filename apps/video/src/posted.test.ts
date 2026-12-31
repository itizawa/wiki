import { describe, expect, it } from "vitest";
import { openPosted, PostedError, sealPosted } from "./posted.ts";

const posted = { videoId: "abc123XYZ_-", videoUrl: "https://www.youtube.com/watch?v=abc123XYZ_-" };

describe("投稿済みの印", () => {
  it("書いたものを、同じ鍵で読める", () => {
    expect(openPosted(sealPosted(posted, "token"), "token")).toEqual(posted);
  });
  it("動画の ID も URL も、そのままでは残らない", () => {
    const text = sealPosted(posted, "token");
    expect(text).not.toContain(posted.videoId);
    expect(text).not.toContain("youtube");
  });
  it("鍵が違う・壊れているときは断る", () => {
    expect(() => openPosted(sealPosted(posted, "token"), "other")).toThrow(PostedError);
    expect(() => openPosted(JSON.stringify(posted), "token")).toThrow(PostedError);
  });
});

describe("暗号は解けたが、中身が知らない形の印", () => {
  it("URL が無いまま先へ進まず、読めない印として断る", () => {
    for (const odd of [null, [], {}, { videoId: "abc" }, { videoId: "abc", videoUrl: 1 }]) {
      expect(() => openPosted(sealPosted(odd as never, "token"), "token")).toThrow(PostedError);
    }
  });
  it("塩や本文が文字列でない印も断る", () => {
    for (const odd of ["null", "[]", '{"salt":1,"iv":1,"tag":1,"data":1}']) expect(() => openPosted(odd, "token")).toThrow(PostedError);
  });
});
