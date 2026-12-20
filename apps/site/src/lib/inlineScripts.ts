import { createHash } from "node:crypto";
import { SIDEBAR_CLOSED, SIDEBAR_STORAGE_KEY } from "./nav";

/**
 * ページに `is:inline` で埋め込むスクリプト。CSP の `script-src` には、この中身のハッシュ（`'sha256-...'`）を並べて許す
 * （Base.astro が `Astro.csp.insertScriptHash` で足す。決まりは docs/operations.md の「公開サイトの CSP」）。
 * - 中身はどのページ・どの wiki でも同じにする。ページや wiki で変わる値は `data-*` 属性で渡し、`document.currentScript` から読む
 *   （中身が変わるとハッシュも変わり、ページごとに許すものが増える）
 * - 外のスクリプト（Google アナリティクス・AdSense）は、ここから `<script>` を作って読み込む。CSP の `'strict-dynamic'` では、
 *   許したスクリプトが作ったスクリプトは許されるが、HTML に直に書いた外のスクリプト（`<script src="https://...">`）は許されない
 */

/** サイドバーを閉じていたら、描く前に閉じた状態にする（読み込みの途中で列が出たり消えたりしない）。開閉は NavDrawer.astro */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(SIDEBAR_STORAGE_KEY)})===${JSON.stringify(SIDEBAR_CLOSED)})document.documentElement.setAttribute("data-sidebar-closed","")}catch{}`;

/**
 * Google アナリティクス。測定 ID は `data-ga-id`。`data-skip-unlisted` があれば、限定公開の URL（`/u/...`）では何もしない
 * （404 のページは、無くなった限定公開の URL でも返る。その URL は Google へ送らない）
 */
export const GOOGLE_TAG_SCRIPT = `(()=>{const{gaId,skipUnlisted}=document.currentScript.dataset;if(skipUnlisted!==undefined&&location.pathname.startsWith("/u/"))return;window.dataLayer=window.dataLayer||[];window.gtag=function(){window.dataLayer.push(arguments)};window.gtag("js",new Date());window.gtag("config",gaId);const tag=document.createElement("script");tag.async=true;tag.src="https://www.googletagmanager.com/gtag/js?id="+encodeURIComponent(gaId);document.head.appendChild(tag)})();`;

/** AdSense（自動広告）のコードを読み込む。読み込む先（パブリッシャー ID 入り）は `data-src` */
export const ADSENSE_SCRIPT = `(()=>{const tag=document.createElement("script");tag.async=true;tag.src=document.currentScript.dataset.src;tag.crossOrigin="anonymous";document.head.appendChild(tag)})();`;

/** `is:inline` で埋め込むスクリプトのすべて。どのページでも、これらのハッシュを CSP に入れる */
export const INLINE_SCRIPTS = [SIDEBAR_SCRIPT, GOOGLE_TAG_SCRIPT, ADSENSE_SCRIPT] as const;

/** CSP の `script-src` に書くハッシュ（引用符は付けない）。`<script>` と `</script>` のあいだの文字列そのもので取る */
export function cspHash(content: string): `sha256-${string}` {
  return `sha256-${createHash("sha256").update(content, "utf8").digest("base64")}`;
}
