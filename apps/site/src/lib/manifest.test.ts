import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseManifest } from "./manifest";

const sample = readFileSync(fileURLToPath(new URL("../../fixtures/manifest.sample.json", import.meta.url).href), "utf8");

describe("parseManifest", () => {
  it("reads the sample manifest without dropping pages, trees or hidden pages", () => {
    const raw = JSON.parse(sample) as { wikis: { key: string; pages: unknown[]; unlisted: Record<string, unknown>[]; trees: unknown[]; gone: unknown[] }[] };
    const read = parseManifest(sample);
    expect(read.wikis.map((w) => w.key)).toEqual(raw.wikis.map((w) => w.key));
    read.wikis.forEach((w, i) => {
      const { pages, unlisted, trees, gone } = raw.wikis[i]!;
      // 限定公開のページのタグは、型に無い項目なので捨てる（サンプルには、漏れないことを確かめるために入れてある）
      const known = unlisted.map(({ tags: _, ...page }) => page);
      expect({ pages: w.pages, unlisted: w.unlisted, trees: w.trees, gone: w.gone }).toEqual({ pages, unlisted: known, trees, gone });
    });
  });

  it("stops the build and says where the shape is wrong, without the content", () => {
    const broken = JSON.parse(sample) as { wikis: { pages: Record<string, unknown>[] }[] };
    broken.wikis[0]!.pages[0]!.title = { secret: "ひみつの題名" };
    const error = (() => {
      try {
        parseManifest(JSON.stringify(broken));
      } catch (e) {
        return String(e);
      }
    })();
    expect(error).toContain("not in the expected shape");
    expect(error).toContain("wikis.0.pages.0.title");
    expect(error).not.toContain("ひみつ");
  });
});
