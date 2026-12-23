/**
 * 公開サイトの応答に付けるヘッダー。Worker（index.ts）と、Worker を通さずに返すファイルの `_headers`（scripts/layout.mjs）の両方が使う。
 */

/**
 * 埋め込んでよい枠（iframe）の行き先。Google マップ（www.google.com）と、YouTube の動画（www.youtube-nocookie.com）と、AdSense の広告の枠
 * （広告は googlesyndication.com・doubleclick.net の枠に入り、不正な表示の検出は adtrafficquality.google、同意の確認は fundingchoicesmessages.google.com の枠を使う）。
 * AdSense を設定していない wiki でも同じ値にする（Worker は wiki ごとの設定を持たない。広告のコードを読み込まなければ、これらの枠は作られない）
 */
const FRAME_SRC = [
  "https://www.google.com",
  "https://www.youtube-nocookie.com",
  "https://*.googlesyndication.com",
  "https://*.doubleclick.net",
  "https://*.adtrafficquality.google",
  "https://fundingchoicesmessages.google.com",
].join(" ");

/**
 * どの応答にも付けるヘッダー。応答が自分で付けたもの（限定公開の no-referrer、画像の CSP など）は上書きしない。
 * ここでは、枠に入れさせないことと、base・object だけを絞る。スクリプト（`script-src`）は、ビルドが数えたハッシュを
 * Report-Only の CSP で別に出している（{@link SCRIPT_SRC_HEADER}）。
 */
export const SECURITY_HEADERS = {
  "content-security-policy": `frame-ancestors 'none'; frame-src ${FRAME_SRC}; base-uri 'self'; object-src 'none'`,
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

/**
 * https だけで開かせる（HSTS）。管理画面（apps/admin/public/_headers）・API と同じ値。preload は付けない。
 */
export const HSTS = "max-age=15552000; includeSubDomains";

/**
 * `script-src` は、まず Report-Only で出す（違反しても止めず、ブラウザのコンソールに出るだけ。報告の送り先は持たない）。
 * 本番で違反が出ないことを確かめてから、`content-security-policy` へ移す（docs/operations.md の「公開サイトの CSP」）
 */
export const SCRIPT_SRC_HEADER = "content-security-policy-report-only";

/** 名前が同じなら中身も同じファイルのキャッシュ。`/_astro/*` に付ける `_headers`（src/integrations/public-files.mjs）と同じ値 */
export const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * wiki ごとのファイルを置くディレクトリ（ビルド結果の `/_wiki/{key}/...`。scripts/layout.mjs）。
 * ここへの要求は必ず Worker を通す（wrangler.toml の run_worker_first）ので、パスを直接指定しても開けない
 */
export const WIKI_DIR = "/_wiki";
