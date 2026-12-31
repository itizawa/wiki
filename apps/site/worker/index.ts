import { imageNameFromPath, isValidWikiKey, pagePath, publicRoutesSchema, ratingSummarySchema, resolvePagePath, wikiKeyFromHost } from "@wiki/shared";
import { HSTS, IMMUTABLE, pageCsp, SECURITY_HEADERS, WIKI_DIR } from "./headers";

export type Env = {
  ASSETS: { fetch(input: Request | URL): Promise<Response> };
  /** アップロードした画像（R2。管理画面の Worker と同じバケット） */
  IMAGES?: { get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null> };
  /**
   * 管理画面と API の Worker（wiki-admin）へのサービスバインディング。読者の評価（`/api/ratings/{pageId}`）を渡す。
   * 無ければ（手元の `wrangler dev` など）評価の経路は 404 で、ページの評価の欄は出ない
   */
  API?: { fetch(input: Request): Promise<Response> };
  /** 公開サイトのドメインの共通部分。wiki は `{key}.{SITE_BASE_DOMAIN}` で公開する */
  SITE_BASE_DOMAIN?: string;
  /** Host で決まらないとき（プレビューの *.workers.dev、手元の開発）に表示する wiki。既定は最初の wiki */
  DEFAULT_WIKI?: string;
};

const FIRST_WIKI = "wiki";
const WIKI_COOKIE = "wiki";
/**
 * どの wiki にも共通のファイル（Astro のスクリプトとスタイル、favicon、ページのカバー画像として用意した `/covers/{key}.svg`）。ビルド結果の直下にある。
 * あるファイルは Worker を通らずに返るので、ここに来るのは無いファイル（404）だけ
 */
const SHARED = /^\/(_astro\/|covers\/[a-z]+\.svg$|favicon\.svg$)/;
/**
 * 名前にハッシュが入るもの（中身が変われば名前も変わる）。wiki のディレクトリを除いたパスで見る。
 * Pagefind の索引の断片。ツリーナビの全体（`/nav.{hash}.json`）は Worker を通らないので、`_headers` で付ける（scripts/layout.mjs）
 */
const HASHED = /^\/pagefind\/(fragment|index)\/[^/]+$/;

/** 廃止したツリーの一覧のページ（/t/main、/t/main/）。 */
const TREE_INDEX = /^\/t\/[^/]+\/?$/;
/** 廃止したツリー経由の記事のページ（/t/main/{nodeId}）。nodeId はページの id と同じ */
const TREE_PAGE = /^\/t\/[^/]+\/([0-9a-z]{10})\/?$/;

/**
 * 読者の評価の集計を、エッジのキャッシュに置く秒数（1日）。評価の欄を開くたびに API の DB（使わない間は止まる）を起こさないため。
 * 評価が付くと、その場所（Cloudflare の拠点）のキャッシュは新しい集計に置き換わる。ほかの拠点では、最大でこの時間だけ古い数が出る
 */
const RATING_CACHE_SEC = 60 * 60 * 24;

/** 読者の評価（ページごと）。API の `/public/w/{key}/pages/{id}/rating` へ渡す */
const RATING = /^\/api\/ratings\/([0-9a-z]{10})$/;

const notFound = () => new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });

/**
 * 公開サイトの Worker。Worker の呼び出しは無料プランで1日10万回までなので、記事が読めることは Worker に頼らない。
 * - 記事（`/p/{id}`）・ツリーナビの全体（`/nav.{hash}.json`）・`/_astro/*`・カバー画像・favicon は、ビルド結果の直下にあり、
 *   Worker を通らずに静的アセットから返る（呼び出しに数えられず、上限に達しても読める）。ここには来ない
 * - ほか（トップ、検索、RSS、限定公開など）は wiki ごとのディレクトリ（`/_wiki/{key}/...`）に分かれていて、
 *   `Host` のサブドメインから wiki を決め、その wiki のディレクトリから返す。パスを直接指定しても、ほかの wiki のディレクトリは開けない
 * - 知らないサブドメインとアーカイブ中の wiki は、ディレクトリが無いので 404（記事の URL だけは、どのサブドメインでも同じ記事が開く。canonical は、その記事の wiki を指す）
 * - 廃止したツリーの一覧（`/t/{treeKey}` と `/t/{treeKey}/`）→ トップへ 301（ツリーはトップのサイドバーに出る）
 * - 廃止したツリー経由の記事（`/t/{treeKey}/{nodeId}`）→ `/p/{nodeId}` へ 301（ツリーは1本なので、記事のページのサイドバーと同じものだった）
 * - slug つきの旧URL（`/p/{id}-{slug}`）→ `/p/{id}` へ 301、公開後に削除された記事 → 410（wiki ごとの page-routes.json）
 * - `/images/{name}`：アップロードした画像。エッジのキャッシュにあれば、R2 を読まずに返す
 * - `/api/ratings/{pageId}`：読者の評価。API の Worker へ渡す（同じオリジンで受けるので、CORS が要らない）
 */
type Ctx = { waitUntil(promise: Promise<unknown>): void };

export default {
  async fetch(request: Request, env: Env, ctx?: Ctx): Promise<Response> {
    const url = new URL(request.url);
    const target = resolveWiki(request, url, env);
    // wiki ではないサブドメイン（管理画面など、ほかの Worker のもの）は、そのまま本来の行き先へ渡す
    if (target === "passthrough") return fetch(request);
    if (target instanceof Response) return withSecurityHeaders(target, url, null);
    const res = await serve(request, url, env, target, ctx);
    return withSecurityHeaders(res, url, isHtml(res) ? await scriptSrc(env, url) : null);
  },
};

/**
 * ビルドが書き出す、ページのスクリプトを絞る CSP（`script-src`）のファイル。scripts/csp.mjs の CSP_FILE。
 * ビルド結果の直下にあり、ブラウザからは開けない（wiki のディレクトリの外）
 */
const SCRIPT_SRC_FILE = "/csp-script-src.txt";

/**
 * {@link SCRIPT_SRC_FILE} の中身。ビルドごとに変わるが、Worker とアセットは一緒に出す（版がずれない）ので、Worker が動いている間は覚えておく。
 * 無いとき（ビルドしていない手元の `wrangler dev` など）は null で、スクリプトを絞らない
 */
const scriptSrcs = new WeakMap<Env["ASSETS"], Promise<string | null>>();

function scriptSrc(env: Env, url: URL): Promise<string | null> {
  let value = scriptSrcs.get(env.ASSETS);
  if (!value) {
    value = env.ASSETS.fetch(new URL(SCRIPT_SRC_FILE, url)).then(
      async (res) => (res.ok ? (await res.text()).trim() || null : null),
      () => {
        scriptSrcs.delete(env.ASSETS);
        return null;
      },
    );
    scriptSrcs.set(env.ASSETS, value);
  }
  return value;
}

const isHtml = (res: Response) => res.headers.get("content-type")?.startsWith("text/html") ?? false;

/** 共通のヘッダーを付ける。`scriptSrc` は HTML の応答のときだけ渡す（CSP に足して、許していないスクリプトを止める） */
function withSecurityHeaders(res: Response, url: URL, scriptSrc: string | null): Response {
  const headers = new Headers(res.headers);
  const common = scriptSrc ? { ...SECURITY_HEADERS, "content-security-policy": pageCsp(scriptSrc) } : SECURITY_HEADERS;
  for (const [name, value] of Object.entries(common)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (url.protocol === "https:") headers.set("strict-transport-security", HSTS);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function serve(request: Request, url: URL, env: Env, target: string, ctx: Ctx | undefined): Promise<Response> {
  if (SHARED.test(url.pathname)) return env.ASSETS.fetch(request);
  if (url.pathname.startsWith("/images/")) return image(request, url, env, ctx);
  const rating = RATING.exec(url.pathname);
  if (rating) return rate(request, url, env, target, rating[1]!, ctx);

  if (TREE_INDEX.test(url.pathname)) return Response.redirect(new URL("/", url).href, 301);
  const treePage = TREE_PAGE.exec(url.pathname);
  if (treePage) return Response.redirect(new URL(pagePath(treePage[1]!), url).href, 301);

  const prefix = `${WIKI_DIR}/${target}`;
  const asset = (pathname: string) => {
    const assetUrl = new URL(url);
    assetUrl.pathname = prefix + pathname;
    return assetUrl;
  };
  // 公開中の記事は Worker を通らずに返るので、ここに来るのは、ファイルの無い /p/ だけ
  if (url.pathname.startsWith("/p/")) return (await missingPage(url, env, asset("/page-routes.json"))) ?? notFoundPage(env, asset("/404"));

  const res = withoutPrefix(await env.ASSETS.fetch(new Request(asset(url.pathname), request)), url, prefix);
  const found = res.status === 404 ? await notFoundPage(env, asset("/404")) : res;
  if (url.pathname.startsWith("/u/")) return unlisted(found);
  if (HASHED.test(url.pathname)) return immutable(found);
  return found;
}

/** ファイルの無い `/p/...`：slug つきの旧URLは 301、公開後に削除された記事は 410。どちらでもなければ null */
async function missingPage(url: URL, env: Env, routesUrl: URL): Promise<Response | null> {
  const routesRes = await env.ASSETS.fetch(routesUrl);
  if (!routesRes.ok) return null;
  const routes = publicRoutesSchema.safeParse(await jsonOrNull(routesRes));
  if (!routes.success) {
    // 旧URLの転送ができないだけなので、500 にはせず、ふつうの 404 を返す
    console.error(`${routesUrl.pathname} is not in the expected shape`);
    return null;
  }
  const result = resolvePagePath(url.pathname, routes.data);
  if (result?.status === 301) return Response.redirect(new URL(result.location, url).href, 301);
  if (result?.status !== 410) return null;
  return new Response(
    '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="robots" content="noindex"><title>削除されました</title><p>この記事は削除されました。<a href="/">トップへ</a></p></html>',
    { status: 410, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** 応答の本文を JSON として読む。JSON でなければ null（使う前に、zod で形を確かめる） */
async function jsonOrNull(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** その wiki の 404 のページ。wiki が無ければ文字だけ */
async function notFoundPage(env: Env, pageUrl: URL): Promise<Response> {
  const page = await env.ASSETS.fetch(pageUrl);
  if (!page.ok) return notFound();
  // 200 のページの印（ETag）は付けない（304 で返ってしまわないように）
  const headers = new Headers(page.headers);
  headers.delete("etag");
  return new Response(page.body, { status: 404, headers });
}

/**
 * どの wiki を返すかを決める。
 * - 本番：`{key}.{SITE_BASE_DOMAIN}` の key
 * - Host で決まらないとき：`?wiki={key}` で選び（Cookie に覚える）、無ければ DEFAULT_WIKI、それも無ければ最初の wiki
 */
function resolveWiki(request: Request, url: URL, env: Env): string | "passthrough" | Response {
  const base = env.SITE_BASE_DOMAIN?.toLowerCase();
  const host = url.host.toLowerCase();
  if (base && (host === base || host.endsWith(`.${base}`))) {
    return wikiKeyFromHost(host, base) ?? "passthrough";
  }

  const chosen = url.searchParams.get("wiki");
  if (chosen !== null) {
    if (!isValidWikiKey(chosen)) return notFound();
    const next = new URL(url);
    next.searchParams.delete("wiki");
    // スクリプトからは読まないので HttpOnly。https のときだけ Secure（手元の http://localhost でも覚えられるように）
    const secure = url.protocol === "https:" ? "; Secure" : "";
    return new Response(null, {
      status: 302,
      headers: { location: next.href, "set-cookie": `${WIKI_COOKIE}=${chosen}; Path=/; SameSite=Lax; HttpOnly${secure}` },
    });
  }
  const cookie = new RegExp(`(?:^|;\\s*)${WIKI_COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
  if (cookie && isValidWikiKey(cookie)) return cookie;
  return env.DEFAULT_WIKI && isValidWikiKey(env.DEFAULT_WIKI) ? env.DEFAULT_WIKI : FIRST_WIKI;
}

/** アセット側のリダイレクト（末尾のスラッシュの付け外しなど）から、wiki のディレクトリ名を取り除く。 */
function withoutPrefix(res: Response, url: URL, prefix: string): Response {
  const location = res.headers.get("location");
  if (!location) return res;
  const to = new URL(location, url);
  if (to.origin !== url.origin || !(to.pathname === prefix || to.pathname.startsWith(`${prefix}/`))) return res;
  to.pathname = to.pathname.slice(prefix.length) || "/";
  const headers = new Headers(res.headers);
  headers.set("location", to.pathname + to.search + to.hash);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * アップロードした画像。本文には `/images/{name}` と書くので、どの wiki のサブドメインでも同じバケットから返す。
 * 名前は変わらないので長くキャッシュさせる。ブラウザに加えて、エッジのキャッシュ（`caches.default`）にも入れ、
 * 2回目からは R2 を読まずに返す。
 * - キーは URL（Host を含む）。同じ画像でも wiki のサブドメインごとに別に入る
 * - 入れるのは 200 の応答だけ。無い画像の 404 は入れない（名前を決めてから保存するので、あとから現れることがある）
 * - キャッシュが無い環境（Node のテスト）と、キャッシュが働かない環境（*.workers.dev のプレビュー）では、毎回 R2 から返す
 */
async function image(request: Request, url: URL, env: Env, ctx: Ctx | undefined): Promise<Response> {
  const name = imageNameFromPath(url.pathname);
  if (!name || !env.IMAGES) return notFound();

  // 名前だけで決まるので、クエリは捨てる（`?x=1` を付け替えて、キャッシュに無い要求を作らせない）
  const cacheKey = `${url.origin}${url.pathname}`;
  const cache = request.method === "GET" ? edgeCache() : null;
  const cached = await cache?.match(cacheKey).catch(() => undefined);
  if (cached) return cached;

  const obj = await env.IMAGES.get(name);
  if (!obj) return notFound();
  const res = new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": IMMUTABLE,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
  // 入れ終わるのは応答を返したあと。失敗しても応答は返す
  if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => undefined));
  return res;
}

/**
 * 読者の評価。読むときは、エッジのキャッシュにある集計を返し、無いときだけ API（DB）に聞く。
 * 集計はどの読者にも同じもの（自分の付けた星はブラウザが覚えている。src/lib/rating.ts）なので、クエリは捨てる。
 * 付けたときは、API が返した新しい集計でキャッシュを置き換える。
 */
async function rate(request: Request, url: URL, env: Env, wiki: string, pageId: string, ctx: Ctx | undefined): Promise<Response> {
  if (!env.API) return notFound();
  if (request.method !== "GET" && request.method !== "PUT") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, PUT" } });
  }
  const cacheKey = `${url.origin}${url.pathname}`;
  const cache = edgeCache();
  if (request.method === "GET") {
    const cached = await cache?.match(cacheKey).catch(() => undefined);
    if (cached) return Response.json(await cached.json(), { headers: { "cache-control": "no-store" } });
  }
  const res = await forwardRating(request, env.API, wiki, pageId);
  if (cache && ctx && res.status === 200) {
    const summary = ratingSummarySchema.safeParse(await jsonOrNull(res.clone()));
    // 知らない形の応答は覚えない（覚えると、直ったあとも1日のあいだ、それを返し続ける）
    if (summary.success) {
      const stored = Response.json({ ...summary.data, mine: null }, { headers: { "cache-control": `public, max-age=${RATING_CACHE_SEC}` } });
      ctx.waitUntil(cache.put(cacheKey, stored).catch(() => undefined));
    } else {
      console.error("the rating summary is not in the expected shape");
    }
  }
  return res;
}

/**
 * 読者の評価を、API の Worker へサービスバインディングで渡す。wiki は Host で決めたものを経路に入れる（読者には選ばせない）。
 * 渡すのは本文と、API が見るヘッダー（オリジン・接続元・本文の形式）だけ。Cookie は渡さない。
 */
async function forwardRating(request: Request, api: NonNullable<Env["API"]>, wiki: string, pageId: string): Promise<Response> {
  const headers = new Headers();
  for (const name of ["origin", "content-type", "cf-connecting-ip"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const target = `https://wiki-admin/api/public/w/${wiki}/pages/${pageId}/rating`;
  return api.fetch(new Request(target, { method: request.method, headers, body: request.method === "PUT" ? await request.arrayBuffer() : undefined }));
}

/** エッジのキャッシュ。Workers のランタイムにだけある */
function edgeCache(): Cache | null {
  return typeof caches === "undefined" ? null : (caches.default ?? null);
}

/** 名前にハッシュの入るファイル：見つかったときだけ、長くキャッシュさせる（404 のページには付けない）。 */
function immutable(res: Response): Response {
  if (res.status !== 200 && res.status !== 304) return res;
  const headers = new Headers(res.headers);
  headers.set("cache-control", IMMUTABLE);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** 限定公開ページ：検索エンジンに載せず、リンク先へ URL を渡さない。 */
function unlisted(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("referrer-policy", "no-referrer");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
