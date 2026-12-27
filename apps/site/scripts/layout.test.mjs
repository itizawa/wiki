import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { layOut } from "./layout.mjs";

let dist = "";
afterEach(async () => {
  await rm(dist, { recursive: true, force: true });
});

/** @param {Record<string, string>} files */
async function build(files) {
  dist = await mkdtemp(join(tmpdir(), "layout-"));
  for (const [path, text] of Object.entries({ _headers: "", "csp-script-src.txt": "script-src 'self'\n", ...files })) {
    await mkdir(dirname(join(dist, path)), { recursive: true });
    await writeFile(join(dist, path), text);
  }
}
const list = async () => (await readdir(dist, { withFileTypes: true, recursive: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dist.length + 1)).sort();

describe("layOut", () => {
  it("moves articles and nav files to the root, and the rest under _wiki, even for a wiki called p", async () => {
    // 記事の無い wiki どうしは、ツリーナビの中身（＝名前）が同じになる
    await build({ "p/index.html": "", "p/p/aaaaaaaaaa.html": "a", "p/nav.00.json": "{}", "notes/index.html": "", "notes/nav.00.json": "{}", "notes/u/Key/index.html": "" });
    await layOut(dist, ["p", "notes"]);
    expect(await list()).toEqual(["_headers", "_wiki/notes/index.html", "_wiki/notes/u/Key/index.html", "_wiki/p/index.html", "csp-script-src.txt", "nav.00.json", "p/aaaaaaaaaa.html"]);
  });

  it("stops when two wikis have the same page id", async () => {
    await build({ "a/p/aaaaaaaaaa.html": "", "b/p/aaaaaaaaaa.html": "" });
    await expect(layOut(dist, ["a", "b"])).rejects.toThrow("aaaaaaaaaa.html");
  });

  it("enforces script-src on articles, in one CSP with the other directives", async () => {
    await build({ "a/index.html": "" });
    await layOut(dist, ["a"]);
    const headers = await readFile(join(dist, "_headers"), "utf8");
    expect(headers).toMatch(/\/p\/\*\n {2}content-security-policy: frame-ancestors 'none'; .*; object-src 'none'; script-src 'self'\n/);
    expect(headers.match(/script-src/g)).toHaveLength(1);
  });

  it("stops when the CSP does not fit in a _headers line", async () => {
    await build({ "a/index.html": "", "csp-script-src.txt": `script-src ${"x".repeat(2000)}` });
    await expect(layOut(dist, ["a"])).rejects.toThrow("too long");
  });
});
