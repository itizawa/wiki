import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** 管理画面の静的アセットに付けるヘッダー（Cloudflare Workers の静的アセットが読む public/_headers） */
const headers = readFileSync(fileURLToPath(new URL("../public/_headers", import.meta.url)), "utf8");

describe("public/_headers", () => {
  it("すべてのパスに HSTS を付ける（includeSubDomains あり、preload なし）", () => {
    const lines = headers.split("\n").filter((line) => !line.startsWith("#"));
    expect(lines[0]).toBe("/*");
    expect(lines).toContain("  Strict-Transport-Security: max-age=15552000; includeSubDomains");
    expect(lines.join("\n")).not.toMatch(/preload/i);
  });
});
