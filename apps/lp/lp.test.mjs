import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import worker, { HSTS, redirectTarget } from "./worker.mjs";

const html = readFileSync(new URL("./public/index.html", import.meta.url), "utf8");

test("www はルートドメインへ、パスとクエリを保って寄せる", () => {
  assert.equal(redirectTarget("https://www.hatchery-works.com/"), "https://hatchery-works.com/");
  assert.equal(redirectTarget("http://www.hatchery-works.com/a?b=1"), "https://hatchery-works.com/a?b=1");
});

test("ルートドメインと、ほかのホストは寄せない", () => {
  assert.equal(redirectTarget("https://hatchery-works.com/"), null);
  assert.equal(redirectTarget("https://wiki.hatchery-works.com/"), null);
});

test("www は 301、ルートは静的アセットへ渡す", async () => {
  const env = { ASSETS: { fetch: async () => new Response("asset") } };
  const moved = await worker.fetch(new Request("https://www.hatchery-works.com/x"), env);
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get("location"), "https://hatchery-works.com/x");
  const served = await worker.fetch(new Request("https://hatchery-works.com/"), env);
  assert.equal(await served.text(), "asset");
});

test("https の応答には HSTS（includeSubDomains、preload なし）を付け、手元の http には付けない", async () => {
  assert.equal(HSTS, "max-age=15552000; includeSubDomains");
  const env = { ASSETS: { fetch: async () => new Response("asset", { headers: { "content-type": "text/html" } }) } };
  const served = await worker.fetch(new Request("https://hatchery-works.com/"), env);
  assert.equal(served.headers.get("strict-transport-security"), HSTS);
  assert.equal(served.headers.get("content-type"), "text/html");
  const moved = await worker.fetch(new Request("https://www.hatchery-works.com/x"), env);
  assert.equal(moved.headers.get("strict-transport-security"), HSTS);
  const local = await worker.fetch(new Request("http://localhost:8787/"), env);
  assert.equal(local.headers.has("strict-transport-security"), false);
});

test("閲覧のみであることが書いてあり、問い合わせの案内は置かない", () => {
  assert.match(html, /いまは閲覧のみです/);
  // 編集するのは持ち主だけなので、問い合わせの案内・フォーム・ページ内リンクは置かない
  assert.doesNotMatch(html, /問い合わせ/);
  assert.doesNotMatch(html, /docs\.google\.com\/forms/);
  assert.doesNotMatch(html, /href="#contact"/);
});

test("画像に代替テキストが付いていて、参照先のファイルがある", () => {
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    assert.match(m[0], /\balt="/, m[0]);
    const src = /src="\/([^"]+)"/.exec(m[0])?.[1];
    assert.ok(src && existsSync(new URL(`./public/${src}`, import.meta.url)), `${src} がある`);
  }
});

test("スマホ向けの viewport と、管理画面への入口がある", () => {
  assert.match(html, /name="viewport" content="width=device-width/);
  assert.match(html, /href="https:\/\/wiki-admin\.hatchery-works\.com"/);
});

test("「公開中の wiki を読む」は、いま公開している wiki（マニュアル）を指す", () => {
  // 以前の行き先 wiki.hatchery-works.com は、key が wiki の wiki が無くなって 404 になっていた
  assert.match(html, /id="public-wiki-link" href="https:\/\/docs\.hatchery-works\.com"/);
  assert.doesNotMatch(html, /href="https:\/\/wiki\.hatchery-works\.com/);
});
