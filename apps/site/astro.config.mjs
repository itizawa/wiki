// @ts-check
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import { publicFiles } from "./src/integrations/public-files.mjs";

// ページはすべて src/pages/[wiki]/ の下にあり、wiki ごとのディレクトリ（dist/{key}/）に出力する。
// オリジンは wiki ごとに違うので `site` は持たず、SITE_BASE_DOMAIN と key から決める（src/lib/manifest.ts）
export default defineConfig({
  output: "static",
  // /p/{id} はファイル、/u/{key}/ はディレクトリとして出す
  build: { format: "preserve" },
  trailingSlash: "ignore",
  // Astro 7 の既定（"jsx"）は、インライン要素のあいだの空白を取り除く。
  // 要素のあいだの空白が消えると文字が詰まる所があり得るので、Astro 6 までの扱い（空白を1つ残す）にしておく
  compressHTML: true,
  integrations: [react(), publicFiles()],
  // CSP の script-src。Astro が /_astro/* のスクリプト・島の読み込み・import map のハッシュを数える。埋め込みのスクリプトのハッシュは Base.astro が足す。
  // 'strict-dynamic'：許したスクリプトが読み込むスクリプト（AdSense の広告のコードなど、読み込む先が多く変わるもの）も許す。
  // 'strict-dynamic' が効くブラウザでは 'self' と URL は無視され、効かない古いブラウザでだけ使われる。'wasm-unsafe-eval' は検索（Pagefind）の WebAssembly。
  // Astro はこれをページの meta に書くが、ビルドのあと scripts/csp.mjs が meta を取り除き、Worker が Report-Only のヘッダーにする
  // （決まりは docs/operations.md の「公開サイトの CSP」）
  security: {
    csp: {
      scriptDirective: {
        resources: ["'self'", "'wasm-unsafe-eval'", "https://www.googletagmanager.com", "https://pagead2.googlesyndication.com"],
        strictDynamic: true,
      },
    },
  },
});
