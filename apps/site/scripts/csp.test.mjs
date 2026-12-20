import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CSP_FILE, cspHash, writeCsp } from "./csp.mjs";

const importMap = JSON.stringify({ integrity: { "/_astro/a.js": "sha256-AAAA" } });
const page = (scriptSrc) =>
  `<html><head><meta http-equiv="content-security-policy" content="${scriptSrc}; style-src 'self';"><script type="importmap">${importMap}</script></head><body></body></html>`;
const scriptSrc = `script-src 'self' 'sha256-AAAA' ${cspHash(importMap)} 'strict-dynamic'`;

let dist;
afterEach(() => rm(dist, { recursive: true, force: true }));

/** ビルド結果の代わり：wiki ごとのページと Pagefind のスクリプト */
async function build(pages, pagefind = { wiki: "pagefind", notes: "pagefind" }) {
  dist = await mkdtemp(join(tmpdir(), "csp-"));
  for (const [path, html] of Object.entries(pages)) {
    await mkdir(join(dist, path, ".."), { recursive: true });
    await writeFile(join(dist, path), html);
  }
  for (const [key, js] of Object.entries(pagefind)) {
    await mkdir(join(dist, key, "pagefind"), { recursive: true });
    await writeFile(join(dist, key, "pagefind/pagefind.js"), js);
  }
  return dist;
}

describe("writeCsp", () => {
  it("moves script-src from the pages' meta to the file, and adds the Pagefind script to it and to the import map", async () => {
    await build({ "wiki/index.html": page(scriptSrc), "notes/p/x.html": page(scriptSrc) });
    await writeCsp(dist, ["wiki", "notes"]);

    const html = await readFile(join(dist, "wiki/index.html"), "utf8");
    expect(html).not.toContain("http-equiv");
    const nextMap = /<script type="importmap">(.*?)<\/script>/.exec(html)?.[1];
    expect(JSON.parse(nextMap)).toEqual({ integrity: { "/_astro/a.js": "sha256-AAAA", "/pagefind/pagefind.js": cspHash("pagefind").slice(1, -1) } });
    expect(await readFile(join(dist, "notes/p/x.html"), "utf8")).toBe(html);
    // 古い import map のハッシュは消え、新しい import map と Pagefind のハッシュが入る。style-src は持たない
    expect(await readFile(join(dist, CSP_FILE), "utf8")).toBe(`script-src 'self' 'sha256-AAAA' ${cspHash(nextMap)} ${cspHash("pagefind")} 'strict-dynamic'\n`);
  });

  it("fails when pages have different script-src, or a page has no CSP", async () => {
    await build({ "wiki/a.html": page(scriptSrc), "wiki/b.html": page(`${scriptSrc} 'sha256-BBBB'`) });
    await expect(writeCsp(dist, ["wiki", "notes"])).rejects.toThrow(/same script-src/);
    await rm(dist, { recursive: true, force: true });
    await build({ "wiki/a.html": "<html><head></head></html>" });
    await expect(writeCsp(dist, ["wiki", "notes"])).rejects.toThrow(/0 CSP meta tags/);
  });

  it("fails when the Pagefind script differs between wikis", async () => {
    await build({ "wiki/a.html": page(scriptSrc) }, { wiki: "one", notes: "two" });
    await expect(writeCsp(dist, ["wiki", "notes"])).rejects.toThrow(/differs between wikis/);
  });
});
