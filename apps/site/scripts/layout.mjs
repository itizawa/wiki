// ビルドの最後に、出力（dist/{key}/...）を配る形に並べ直す（wrangler.toml の run_worker_first）。
// - wiki ごとのディレクトリは dist/_wiki/{key}/ へ移す。Worker だけが読む
// - 公開中の記事（p/{id}.html）とツリーナビの全体（nav.{hash}.json）は dist の直下へ移し、Worker を通さずに返す。
//   Worker の呼び出しに数えられないので、無料プランの1日10万回に達しても記事は読める。
//   ページの id は全 wiki で重ならず、nav は名前が中身のハッシュなので、wiki ごとに分けなくてよい
// - Worker を通らないぶんのヘッダーは、_headers に書く（値は worker/headers.ts と共通）
import { access, appendFile, mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { HSTS, IMMUTABLE, pageCsp, SECURITY_HEADERS, WIKI_DIR } from "../worker/headers.ts";
import { CSP_FILE } from "./csp.mjs";

/** _headers の1行の長さの上限（Cloudflare の決まり） */
const MAX_HEADER_LINE = 2000;

/** @param {string} path @param {Record<string, string>} headers */
const rule = (path, headers) => `${[path, ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`)].join("\n")}\n`;

/**
 * @param {string} dist ビルド結果のディレクトリ
 * @param {string[]} wikis wiki の key
 */
export async function layOut(dist, wikis) {
  const wikiRoot = join(dist, WIKI_DIR);
  const pagesDir = join(dist, "p");
  // 先に全部の wiki を移す（直下に作る p/ と、同じ名前の wiki がぶつからないように）
  await mkdir(wikiRoot);
  for (const key of wikis) await rename(join(dist, key), join(wikiRoot, key));
  await mkdir(pagesDir);
  for (const key of wikis) {
    const from = join(wikiRoot, key);
    for (const name of await readdir(join(from, "p")).catch(() => [])) {
      const to = join(pagesDir, name);
      if (await access(to).then(() => true, () => false)) throw new Error(`layout: two wikis have the page ${name}`);
      await rename(join(from, "p", name), to);
    }
    for (const name of await readdir(from)) {
      if (/^nav\.[0-9a-f]+\.json$/.test(name)) await rename(join(from, name), join(dist, name));
    }
  }

  const common = { ...SECURITY_HEADERS, "strict-transport-security": HSTS };
  const scriptSrc = (await readFile(join(dist, CSP_FILE), "utf8")).trim();
  const csp = pageCsp(scriptSrc);
  // 長すぎる行は Cloudflare が読まず、記事の CSP が丸ごと外れる。気づかずに出さないよう、ここで止める。
  // 長さを決めるのはコード（スクリプトの数）で、記事の中身ではない。CI の build:sample も同じところで落ちる
  const line = `  content-security-policy: ${csp}`.length;
  if (line > MAX_HEADER_LINE) throw new Error(`layout: the CSP for articles is too long for _headers (${line} > ${MAX_HEADER_LINE} characters)`);
  await appendFile(
    join(dist, "_headers"),
    `\n${rule("/p/*", { ...common, "content-security-policy": csp })}\n${rule("/nav.*", { ...common, "cache-control": IMMUTABLE })}`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const manifest = JSON.parse(await readFile(process.env.MANIFEST_PATH ?? ".manifest.json", "utf8"));
  await layOut(new URL("../dist/", import.meta.url).pathname, manifest.wikis.map((/** @type {{ key: string }} */ w) => w.key));
}
