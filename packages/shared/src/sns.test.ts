import { describe, expect, it } from "vitest";
import {
  BLUESKY_POST_MAX_GRAPHEMES,
  blueskyConnectInput,
  blueskyPostLength,
  blueskyPostUrl,
  blueskyTestPostInput,
  snsTestPostInput,
  xPostUrl,
  xPostWeight,
} from "./sns";

describe("xPostWeight", () => {
  it("counts half-width characters as one and full-width characters as two", () => {
    expect(xPostWeight("hello")).toBe(5);
    expect(xPostWeight("こんにちは")).toBe(10);
    expect(xPostWeight("wiki を公開")).toBe(4 + 1 + 2 + 4);
    expect(xPostWeight("")).toBe(0);
  });

  it("counts a URL as 23, whatever its length", () => {
    expect(xPostWeight("https://example.com/")).toBe(23);
    expect(xPostWeight(`https://example.com/${"a".repeat(200)}`)).toBe(23);
    expect(xPostWeight("公開しました https://wiki.example.com/guide/start です")).toBe(12 + 1 + 23 + 1 + 4);
  });

  it("counts letters up to U+10FF and general punctuation as one, and the next character as two", () => {
    for (const cp of [0x10ff, 0x2000, 0x200d, 0x2010, 0x2019, 0x201f, 0x2032, 0x2037]) expect(xPostWeight(String.fromCodePoint(cp)), cp.toString(16)).toBe(1);
    for (const cp of [0x1100, 0x1fff, 0x200e, 0x200f, 0x2020, 0x2031, 0x2038, 0x2026]) expect(xPostWeight(String.fromCodePoint(cp)), cp.toString(16)).toBe(2);
  });

  it("counts an http URL like an https one", () => {
    expect(xPostWeight("http://example.com/abc")).toBe(23);
  });

  it("counts an emoji outside the basic plane as two", () => {
    expect(xPostWeight("🎉")).toBe(2);
  });
});

describe("snsTestPostInput", () => {
  it("trims the text and refuses an empty or too long one", () => {
    expect(snsTestPostInput.parse({ text: "  テスト  " })).toEqual({ text: "テスト" });
    expect(snsTestPostInput.safeParse({ text: "   " }).success).toBe(false);
    expect(snsTestPostInput.safeParse({ text: "あ".repeat(140) }).success).toBe(true);
    expect(snsTestPostInput.safeParse({ text: "あ".repeat(141) }).success).toBe(false);
  });
});

describe("xPostUrl", () => {
  it("builds the URL of a post", () => {
    expect(xPostUrl("my_wiki", "1445880548472328192")).toBe("https://x.com/my_wiki/status/1445880548472328192");
  });
});

describe("blueskyPostLength", () => {
  it("counts graphemes, so an emoji sequence or a Japanese character is one", () => {
    expect(blueskyPostLength("hello")).toBe(5);
    expect(blueskyPostLength("こんにちは")).toBe(5);
    expect(blueskyPostLength("👨‍👩‍👧🎉")).toBe(2);
    expect(blueskyPostLength("")).toBe(0);
  });
});

describe("blueskyTestPostInput", () => {
  it("trims the text and refuses an empty or too long one", () => {
    expect(blueskyTestPostInput.parse({ text: "  テスト  " })).toEqual({ text: "テスト" });
    expect(blueskyTestPostInput.safeParse({ text: "   " }).success).toBe(false);
    expect(blueskyTestPostInput.safeParse({ text: "あ".repeat(BLUESKY_POST_MAX_GRAPHEMES) }).success).toBe(true);
    expect(blueskyTestPostInput.safeParse({ text: "あ".repeat(BLUESKY_POST_MAX_GRAPHEMES + 1) }).success).toBe(false);
  });
});

describe("blueskyConnectInput", () => {
  it("accepts a handle (dropping the @ and lowering the case) or a did", () => {
    expect(blueskyConnectInput.parse({ handle: " @My-Wiki.bsky.social " })).toEqual({ handle: "my-wiki.bsky.social" });
    expect(blueskyConnectInput.parse({ handle: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" })).toEqual({ handle: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" });
    for (const handle of ["", "wiki", "not a handle", "https://bsky.app/profile/a.bsky.social", "-a.bsky.social", "did:plc:short"]) {
      expect(blueskyConnectInput.safeParse({ handle }).success).toBe(false);
    }
  });

  it("takes a handle of up to 253 characters", () => {
    const of = (length: number) => `${"a".repeat(length - 192)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}`.slice(0, length);
    expect(of(253)).toHaveLength(253);
    expect(blueskyConnectInput.safeParse({ handle: of(253) }).success).toBe(true);
    expect(of(254)).toHaveLength(254);
    expect(blueskyConnectInput.safeParse({ handle: of(254) }).success).toBe(false);
  });
});

describe("blueskyPostUrl", () => {
  it("builds the URL of a post from its AT URI", () => {
    expect(blueskyPostUrl("wiki.example.com", "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3kabcdefg2k2a")).toBe(
      "https://bsky.app/profile/wiki.example.com/post/3kabcdefg2k2a",
    );
  });
});
