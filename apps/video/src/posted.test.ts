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
