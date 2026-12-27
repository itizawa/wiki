// 並べ直したあと（scripts/layout.mjs）の出力を検査する（CI用）。直下にあるものは Worker を通らず、どのサブドメインからも読める。
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const admin = new URL("../../admin/public/", import.meta.url).pathname;
const list = async (dir) => (await readdir(join(dist, dir))).sort();
let failures = 0;
const check = (ok, message) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
  if (!ok) failures++;
};

const top = await list(".");
const navs = top.filter((name) => /^nav\.[0-9a-f]{16}\.json$/.test(name));
const rest = top.filter((name) => !navs.includes(name));
check(rest.join() === "_astro,_headers,_wiki,covers,csp-script-src.txt,favicon.svg,p", `the root holds only the files served without the Worker (got ${rest.join(", ")})`);
check(navs.length === 2, "each wiki's nav file is at the root");
check((await list("p")).join() === "aaaaaaaaa1.html,aaaaaaaaa2.html,bbbbbbbbb1.html", "every wiki's public pages are at /p/");
check((await list("_wiki")).join() === "notes,wiki", "each wiki's other files are under /_wiki/{key}/");
check((await list("_wiki/wiki/u")).length === 1 && (await list("_wiki/wiki/p")).length === 0, "unlisted pages stay behind the Worker");

// 直下のファイルに、限定公開・削除済みのページの内容や key が無いこと
const secrets = ["Unl1stedKeyAbCdEfGhIjK", "ひみつのあいことば", "限定公開のメモ", "ggggggggg1", "N0tesUnl1stedKeyAbCdEf", "のーとのひみつ", "ノートの限定公開", "hhhhhhhhh1"];
const leaks = [];
for (const path of [...navs, ...(await list("p")).map((name) => `p/${name}`)]) {
  const text = await readFile(join(dist, path), "utf8");
  leaks.push(...secrets.filter((word) => text.includes(word)).map((word) => `${path}: ${word}`));
}
check(leaks.length === 0, `the files served without the Worker hold nothing of unlisted or deleted pages${leaks.length ? ` (${leaks.join(", ")})` : ""}`);

const rules = Object.fromEntries((await readFile(join(dist, "_headers"), "utf8")).split(/\n(?=\S)/).map((block) => [block.split("\n")[0], block]));
for (const path of ["/p/*", "/nav.*"]) check(rules[path]?.includes("content-security-policy: frame-ancestors 'none'") && rules[path].includes("strict-transport-security: "), `_headers has the security headers for ${path}`);
const articleCsp = rules["/p/*"]?.split("\n").find((line) => line.startsWith("  content-security-policy: ")) ?? "";
check(articleCsp.includes("; script-src ") && articleCsp.length <= 2000, `_headers enforces the script-src for articles (${articleCsp.length} of 2,000 characters)`);
check(!rules["/p/*"]?.includes("cache-control"), "articles are not cached for long");
check(rules["/nav.*"]?.includes("cache-control: public, max-age=31536000, immutable"), "nav files are cached for long");

// ゾーンのルートは管理画面のホストにも当たるので、同じパスのファイルは同じ中身でなければならない
for (const path of ["favicon.svg", ...(await list("covers")).map((name) => `covers/${name}`)]) {
  const same = (await readFile(join(dist, path))).equals(await readFile(join(admin, path)).catch(() => Buffer.alloc(0)));
  if (!same) check(false, `${path} is the same file as the admin's`);
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
