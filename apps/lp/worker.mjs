/** LP を配る Worker。www はルートドメインへ 301 で寄せ、それ以外は public/ の静的ファイルを返す。 */
export const ROOT_HOST = "hatchery-works.com";

/** www のホストなら、同じパスとクエリのルートドメインの URL。それ以外は null */
export function redirectTarget(requestUrl) {
  const url = new URL(requestUrl);
  if (url.hostname !== `www.${ROOT_HOST}`) return null;
  url.protocol = "https:";
  url.host = ROOT_HOST;
  return url.toString();
}

/**
 * https だけで開かせる（HSTS）。ルートドメインで includeSubDomains を付けると、管理画面と公開サイトのサブドメインにも効く。
 * 管理画面・API・公開サイトと同じ値。preload は付けない。手元の http（`wrangler dev`）では付けない
 */
export const HSTS = "max-age=15552000; includeSubDomains";

function withHsts(request, res) {
  if (new URL(request.url).protocol !== "https:") return res;
  const headers = new Headers(res.headers);
  headers.set("strict-transport-security", HSTS);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default {
  async fetch(request, env) {
    const target = redirectTarget(request.url);
    if (target) return withHsts(request, Response.redirect(target, 301));
    return withHsts(request, await env.ASSETS.fetch(request));
  },
};
