# apps/site

公開サイト（Astro SSG → Cloudflare Workers の静的アセット）。UI部品はReactで書き、Astroがページを静的生成する（検索・ツリーナビなど動く部分だけReactアイランドとして読者側で動かす）。

## ビルド

```sh
pnpm build          # API_ORIGIN と EXPORT_TOKEN で /export/public を取得してビルド → Pagefind
pnpm build:sample   # fixtures/manifest.sample.json でビルドし、scripts/verify-build.mjs で検査
```

マニフェストをどこから持ってくるかは、`scripts/manifest-source.mjs` が次の順で決める。

1. `MANIFEST_PATH` があれば、そのファイル（`build:sample`）
2. Workers Builds の、`main` 以外のブランチのビルド（プレビュー。`WORKERS_CI_BRANCH` が `main` でない）なら、サンプルデータ（`fixtures/manifest.sample.json`）。**`EXPORT_TOKEN` が渡っていても、API は呼ばない**（プレビューの URL に、本番の限定公開の内容を残さないため）
3. それ以外（本番のビルド、手元）は、API の `/export/public`。`API_ORIGIN` か `EXPORT_TOKEN` が無ければ失敗する（本番がサンプルデータで出ることは無い）

1回のビルドで全 wiki のぶんを作る。ページはすべて `src/pages/[wiki]/` の下にあり、いったん wiki ごとのディレクトリ（`dist/{key}/`）に出力したあと、最後に `scripts/layout.mjs` が次の形に並べ直す。

```
dist/
  _astro/ covers/ favicon.svg   どの wiki にも共通のファイル
  p/{id}.html                   全 wiki の公開中の記事
  nav.{hash}.json               wiki ごとのツリーナビの全体
  _wiki/{key}/                  wiki 1つ分の残り（index.html, u/, search.html, feed.xml, sitemap.xml, robots.txt, ads.txt, 404.html,
                                page-routes.json, pagefind/）
```

**`_wiki/` の外にあるファイルは、Worker を通さずに静的アセットから返る。** Worker の呼び出しは無料プランで1日10万回まで（アカウント全体）だが、Worker を通さない静的アセットは数えられず、上限も無い。記事を読むだけなら Worker を使わないので、アクセスが急に増えても、上限に達しても、記事は読める（docs/operations.md の「無料プランの上限と大量アクセス」）。

ファイルの無いパスと `_wiki/` は `worker/index.ts` に渡る。Worker は `Host` のサブドメイン（`{key}.{SITE_BASE_DOMAIN}`）から wiki を決め、`_wiki/{key}/` の下から返す。`/_wiki/*` は必ず Worker を通す（`wrangler.toml` の `run_worker_first`）ので、パスを直接指定してもほかの wiki のディレクトリは開けない。知らないサブドメイン、アーカイブ中の wiki、公開サイトを非公開にしている wiki（`wikis.site_public` が false。API が `/export/public` のマニフェストに入れない）は、ディレクトリが無いので 404 になる。非公開の間も、各ページの公開範囲は変わらず、公開に戻して次のビルドが終われば元のとおりに出る。

- 直下のファイルは、どの wiki のサブドメインからも同じものが読める。そのため、公開中の記事の URL（`/p/{id}`）は、別の wiki のサブドメインで開いても同じ記事が出る（canonical は、その記事の wiki を指す）。限定公開の内容は直下に出さない。`_astro/` に wiki ごとの内容が無いことは `scripts/verify-build.mjs` が、直下の全体は `scripts/verify-layout.mjs` が確かめる（`build:sample`）
- ゾーンのルートは管理画面（`wiki-admin`）のホストにも当たるので、管理画面にもあるパス（`/favicon.svg` と `/covers/*`）は、管理画面と同じ中身にしておく（これも `verify-layout.mjs` が確かめる）
- Worker を通らないぶんのセキュリティヘッダーは、`layout.mjs` が `_headers` に書く。値は Worker と共通（`worker/headers.ts`）

キャッシュ（`Cache-Control`）は次のとおり。HTML には付けない（公開・非公開がすぐ反映されなくなる）。

| パス | `Cache-Control` | 付ける場所 |
|---|---|---|
| `/_astro/*` | `public, max-age=31536000, immutable` | `_headers`（`src/integrations/public-files.mjs`）。Worker を通らないので、ここでしか付けられない |
| `/nav.{hash}.json` | 同上 | `_headers`（`scripts/layout.mjs`） |
| `/pagefind/fragment/*` `/pagefind/index/*`（名前にハッシュが入る、検索の索引の断片） | 同上 | `worker/index.ts`。見つかったときだけ付ける（`_headers` に書くと、無いファイルの 404 にも付く） |
| `/images/{name}` | 同上 | `worker/index.ts`。エッジのキャッシュ（`caches.default`）にも入れる |
| ほか（HTML、`pagefind.js`、`feed.xml` など） | 静的アセットの既定（`public, max-age=0, must-revalidate`） | — |

検索の索引（Pagefind）、RSS、サイトマップ、`robots.txt`、ツリーナビの全体（`nav.{hash}.json`）、`page-routes.json` は wiki ごとに分かれる。canonical などのオリジンは `SITE_BASE_DOMAIN` と key から決め、サイト名は wiki の表示名を使う。テーマの色（`--bg` `--accent` ほかの CSS の変数一式）・ロゴ・ファビコンも wiki ごとのテーマ（マニフェストの `theme`）から出し分ける（`src/layouts/Base.astro`）。

`build:sample` の検査は、限定公開の漏れに加えて、ある wiki の内容（テーマを含む）が別の wiki の出力に混ざっていないことも確かめる。

### Google Analytics とサーチコンソール

wiki ごとの設定（マニフェストの `gaMeasurementId` / `searchConsoleVerification`。管理画面の「設定」で入れる）があれば、`src/layouts/Base.astro` がその wiki のページの `<head>` に Google タグ（gtag.js）と `<meta name="google-site-verification">` を出す。どのページに出すかは `src/lib/googleTags.ts` が決める。

- 限定公開のページ（`noindex`）には、どちらも出さない。Google へ URL が送られると、限定公開の URL が外へ出てしまうため
- 404 のページには出す（リンク切れを GA で見つけられる）。ただし 404 は無くなった限定公開の URL（`/u/...`）でも返るので、そのときはブラウザの側で Google タグを読み込まない
- 値は HTML にそのまま出るので、形の合わないもの（`packages/shared/src/wiki.ts` の `isGaMeasurementId` / `isSearchConsoleVerification`）は出さない
- gtag.js は、埋め込みのスクリプト（`src/lib/inlineScripts.ts`）が `<script>` を作って読み込む。CSP の `'strict-dynamic'` で許すため（docs/operations.md の「公開サイトの CSP」）
- `build:sample` の検査で、設定のある wiki の公開ページに入っていること、限定公開のページと未設定の wiki に入っていないことを確かめる

### Google AdSense

wiki ごとの設定（マニフェストの `adsensePublisherId`。`ca-pub-XXXX`。管理画面の「設定」の「連携」で入れる）があれば、`src/layouts/Base.astro` がその wiki のページの `<head>` に `<meta name="google-adsense-account">` と自動広告のコード（`adsbygoogle.js?client=ca-pub-XXXX`）を出す。どのページに出すかは `src/lib/adsense.ts` が決める。

- 限定公開のページ（`noindex`）と 404 のページには出さない（404 は、AdSense のポリシーでエラーのページに広告を出せないため。GA と違い、404 にも出さない）
- `/ads.txt`（`src/pages/[wiki]/ads.txt.ts`）は、パブリッシャー ID のある wiki にだけ出す。中身は `google.com, pub-XXXX, DIRECT, f08c47fec0942fa0`（ads.txt には `ca-` を付けない）。無い wiki は、ファイルが無いので 404。`robots.txt` と同じく、Worker が wiki のディレクトリから返す
- 値は HTML と ads.txt にそのまま出るので、形の合わないもの（`packages/shared/src/wiki.ts` の `isAdsensePublisherId`）は出さない
- 自動広告のコードは、埋め込みのスクリプト（`src/lib/inlineScripts.ts`）が `<script>` を作って読み込む。CSP の `'strict-dynamic'` で許すため（docs/operations.md の「公開サイトの CSP」）
- 広告は iframe に入るので、Worker の CSP の `frame-src` に AdSense の枠の行き先を入れてある（`worker/index.ts` の `FRAME_SRC`）
- `build:sample` の検査で、設定のある wiki の公開ページに入っていること、限定公開のページ・404・未設定の wiki に入っていないこと、ads.txt の中身と、未設定の wiki に ads.txt が無いことを確かめる

## URL

wiki ごとのサブドメイン（`https://{key}.hatchery-works.com`）の下に、次の URL がある。

| URL | 内容 |
|---|---|
| `/p/{id}` | 記事（正規）。slug つきの旧URL（`/p/{id}-{slug}`）は301、削除済みは410（`worker/index.ts`） |
| `/t/{treeKey}/{nodeId}` | 廃止。`/p/{nodeId}` へ 301（`worker/index.ts`）。ツリーは1本なので、記事のページと同じサイドバーを出すだけの再掲だった。ツリーナビのリンクは `/p/` を指す |
| `/t/{treeKey}`、`/t/{treeKey}/` | 廃止。トップへ 301（`worker/index.ts`）。ツリーはトップと記事のサイドバーに出る |
| `/nav.{hash}.json` | ツリーナビの全体。記事のページのツリーナビが読む。名前に中身のハッシュが入り、ブラウザに1年キャッシュさせる（下の「サイドバー（ページ一覧）」） |
| `/u/{unlisted_key}/` | 限定公開。noindex、検索・サイトマップ・RSS・ナビには出さない。Google のタグ（上の「Google Analytics とサーチコンソール」）と AdSense のコードも出さない |
| `/search?q=` | Pagefind（アイランド、インデックスは遅延ロード） |
| `/tags` | タグの一覧（名前と記事の数）。公開するタグの付いた記事が1つも無い wiki には無い（404）。下の「タグ」 |
| `/tags/{tagId}` | そのタグが付いた記事の一覧。並びは新着一覧と同じ |
| `/feed.xml` `/sitemap.xml` | publicのみ。サイトマップには、タグのページも入る |
| `/ads.txt` | AdSense のパブリッシャー ID のある wiki だけ（上の「Google AdSense」） |
| `/images/{name}` | アップロードした画像。R2 のバケット（バインディング `IMAGES`）から返す。どの wiki でも同じ（`worker/index.ts`）。2回目からはエッジのキャッシュから返し、R2 を読まない（キーは Host を含む URL。プレビューの `*.workers.dev` ではキャッシュが働かず、毎回 R2 から返す） |

別の wiki のページへのリンクは、外部リンクと同じ扱いになる（`/p/{id}` と書いても、その wiki に無いページなのでテキストだけになる）。

## タグ

管理画面の「設定」の「タグ管理」で「公開サイトに出す」にしたタグだけを出す（既定は出さない）。タグはワークフローの起点や工程の管理にも使うので、出さないタグは、名前も ID もマニフェストに入れない（API の `publishing/manifest.ts`）。

- タグは記事ごとに持つ（マニフェストの `pages[].tags`。無ければ空とみなす）。一覧と記事の数は、公開中の記事の側から集める（`src/lib/tags.ts`）ので、公開中の記事が1つも無いタグは出ない
- 限定公開のページには、タグを出さない
- URL には ID を使う。名前を変えても URL は変わらない
- タグのページは検索の索引に入らない（`data-pagefind-body` は記事のページにだけ付ける）
- `build:sample` の検査で、限定公開のページにタグが出ないこと、タグの無い wiki にページもメニューも無いこと、別の wiki に混ざらないことを確かめる

## サイドバー（ページ一覧）

記事（`/p/`）・トップ（`/`）・検索（`/search`）・タグ（`/tags`、`/tags/{tagId}`）は、左にサイドバーを置く2カラム（`page.module.css` の `.withNav`、列は `components/NavDrawer.astro`）。列の上に、サイト全体にまたがる「検索」「タグ」（公開するタグがあるときだけ）「RSS」（ヘッダーの「…」メニューには置かない）、その下に「ページ一覧」（ツリーナビ）を並べる。階層という言葉は、読む人に伝わりにくいので画面には出さない。公開ページの入ったツリーが無ければ、ページ一覧は出さず、検索と RSS だけにする。

- 幅 800px を超えると、ナビは左のサイドバーになる。ウィンドウの左端に付き、ヘッダーの下からページの下端まで伸びる（背景は `global.css` の `--sidebar-bg`、幅は `--sidebar-width`）。スクロールしても中身は画面に張り付き、中身が長ければ列の中でスクロールする
  - 並べているのは `<body>` のグリッド（`Base.module.css` の `.hasNav`）。フッターも本文の列に入るので、サイドバーがページの下端まで届く
  - 列の上の「サイドバーを閉じる」で閉じ、閉じている間だけヘッダーの左端に出る「サイドバーを開く」で開く。本文の幅は開閉で変えず（`--main-width`）、閉じたら中央に寄せる。開閉は 0.18 秒の動きで、列の幅（グリッドの列）を縮め・広げ、中身を薄くする（管理画面のサイドバーと同じ長さ。`prefers-reduced-motion` では動かさない）。動かすのはボタンを押したときだけで、`NavDrawer.astro` が `html[data-sidebar-animating]` を 0.25 秒付ける。読み込み時の開閉の状態は動かさない
  - 閉じたことは `localStorage`（`wiki:sidebar`）に覚え、次のページでも同じ状態にする。`<head>` のインラインスクリプトが描く前に `html[data-sidebar-closed]` を付けるので、読み込みの途中で列が出たり消えたりしない
  - スクリプトが動かなければ、サイドバーは開いたまま（「サイドバーを閉じる」は出ない）
- 幅 800px 以下では、ナビを本文の下には出さず、ヘッダーの左端の「ページ一覧を開く」（☰）で左のドロワーとして開く。同じ `<aside>` を CSS で切り替えるので、ツリーは1か所にしか出ない
  - 幕・閉じるボタン・Esc・ドロワーの中のリンクで閉じる。開いている間は後ろをスクロールさせず、ドロワーのほかを `inert` にしてフォーカスを中にとどめる。閉じたらボタンにフォーカスを戻す
  - スクリプトが動かなければ、ボタンはトップ（`/`）へのリンクのまま
  - 404・限定公開のページには、ボタンもドロワーも出さない（`Base.astro` の `nav` を渡したページだけ）
- ナビの列は `data-pagefind-ignore` で、検索の索引に入れない

### ツリーの中身の持ち方

記事のページ（`/p/`）の HTML には、ツリーのうち最初の表示に出る分だけを入れる。ツリー全体を全ページに入れると、ページの大きさがページ数に比例し、出力の合計がページ数の2乗で増えるため。

- HTML に入れる分（`src/lib/nav.ts` の `initialNavItems`）：最上位とその子、現在地までの祖先とその兄弟、現在地の子。これは、ツリーナビが最初に開いて見せる範囲と同じ。閉じている枝の子は入れず、「子がある」という印（`more`）だけを付ける
- ツリー全体は、wiki ごとに1つの JSON（`/nav.{hash}.json`。`src/pages/[wiki]/nav.[hash].json.ts`）に出す。形は `{ "trees": { "{treeKey}": NavItem[] } }` で、`NavItem` は `{ nodeId, title, icon, href, children }`
  - 入るのは公開ツリー（マニフェストの `trees`。API が公開ページだけに絞ったもの）だけ。限定公開・非公開のページは、題名も id も入らない
  - Worker を通さずに返す。公開ページの題名と id だけなので、どのサブドメインから読めてもよい
  - 名前の `{hash}` は中身の SHA-256 の先頭16文字（`src/lib/manifest.ts` の `navFile`）。記事のページの HTML が、その名前を参照する。中身が変われば名前も変わるので、`_headers` で `Cache-Control: public, max-age=31536000, immutable` を付け、ブラウザは2ページ目から読みに行かない。ツリーが変わったあとに開いた記事は、新しい名前を読む
- ツリーナビ（`src/components/TreeNav.tsx`）は、動き出したあと（`client:idle`）に `/nav.{hash}.json` を読み、届いたら中身を入れ替える。開閉の状態はそのまま残る
  - 読み込む前・JavaScript が動かないとき：HTML に入れた分がそのまま出る（今までの最初の表示と同じ）
  - 読み込みが終わる前に閉じている枝を開いたとき：その枝の下に「読み込み中…」を出し、届いたら中身に変わる
  - 読み込めなかったとき：見た目は変わらず、HTML に入れた分のリンクで移れる（移った先のページには、その周りの分が入っている）。閉じている枝を開くともう一度読みに行き、だめならその枝の下に「下のページを読み込めませんでした。」と「もう一度読み込む」を出す
- トップ（`/`）は、wiki に1枚なので、今までどおりツリー全体を HTML に入れる
- `build:sample` の検査で、`nav.{hash}.json` に限定公開・非公開・削除済みのページと別の wiki のページが無いこと、名前が中身のハッシュになっていて記事の HTML がその名前を読むこと、限定公開のページがツリーを読まないことを確かめる

## コードブロック

- 言語の付いたコードブロックは、ビルド時に色分けする（Shiki、`src/lib/markdown.ts`）。ライト用とダーク用の色を両方 HTML に持たせ、OS の設定で切り替える。読む人のブラウザに送る JavaScript は増えない
- 色分けする言語は、管理画面で選べるもの（`apps/admin/src/editor/CodeBlockMenu.tsx`）とその別名。言語が無い・知らない言語のブロックは、色を付けずに出す
- 横にはみ出すブロックには、スクリプトが「折り返す」を足す（`src/components/Article.astro`）。折り返しの状態は Markdown に保存できないので、読む側だけの切り替えにしている（編集画面のコードは横スクロールのまま）
- **Mermaid の図は描かない**。言語 `mermaid` のコードブロックは、ほかの知らない言語と同じく、色の付かないコードとして出る（#40 で決めた）
  - 読む人のブラウザで描くと、Mermaid（12.1.0 の ESM 版で、圧縮前およそ 5.4MB・104ファイル。遅延読み込みにしても、図のあるページでは数百KB〜を読む）が、このサイトでいちばん大きい JavaScript になる。コードの色分けは JavaScript を送らずに済ませている
  - ビルド時に SVG へ変えるには、ビルドにヘッドレスブラウザが要る
  - 公開サイトだけで描くと、書く人は公開するまで図を見られない。編集画面でも描くなら、同じ大きさのものを管理画面にも入れることになる
  - 図は、画像にして貼れば載せられる。あとから描くようにしても、書いてある ` ```mermaid ` のブロックはそのまま使える（本文の形式は変わらない）

## プレゼンモード

ヘッダー右端の「…」メニューにある「プレゼンモードで表示」を押すと（スライドが2枚以上になる記事だけに出る。メニューには、ほかに検索と RSS が入る。`src/layouts/Base.astro`）、その記事をスライドとして見られる。公開ページ・ツリー経由・限定公開のどれでも同じ（`src/components/Article.astro`）。

- 記事のページの上に重ねて出す（`<dialog>` のモーダル）。URL は変わらず、プレゼン用のページも作らない。ビルドの出力は、空の `<dialog>` が記事に足されるだけで、サイトマップ・RSS・Pagefind の索引には出ない（どちらも `data-pagefind-ignore`）
- ボタンは `hidden` で出力し、スクリプトが、スライドが2枚以上になる記事でだけ見えるようにする。JavaScript が動かない環境と、本文の無い記事には出ない
- スライドの分け方（`src/lib/slides.ts`。管理画面のプレゼンモードと同じ分け方にするが、コードは共有しない）
  - 1枚目は記事のタイトルだけ
  - 本文は、いちばん上の階層にある見出し（`h1`〜`h6`）ごとに新しいスライドにする。区切り線（`---`）でも区切り、区切り線そのものは出さない
  - 引用・コールアウト・トグル・リスト・表の中の見出しや区切り線では区切らない。最初の見出しより前の本文は、タイトルの次のスライドになる。中身の無いスライドは作らない
  - 目次・日付の行・「広告を含みます」・被リンク・ツリーのナビは入らない
- スライドの中身は、表示中の本文の要素を複製して作る。複製からは、見出しの `id`、コードブロックの「コピー」「折り返す」、画像の拡大表示のボタンを外す（スライドの中の画像は、押しても拡大しない）。トグルは閉じた状態から始まり、押すと開く
- 1枚に収まらないスライドは、収まるまで全体を縮める（0.5 倍まで）。それでも収まらなければ、そのスライドの中で縦にスクロールする
- 操作部品はいつも出ている：右上に「全画面表示」（Fullscreen API が使えない環境では出ない）と「プレゼンモードを終了」、下に「前のスライド」「次のスライド」と、いま何枚目か

| キー | 動き |
|---|---|
| Space / → / PageDown | 次のスライド |
| ← / PageUp | 前のスライド |
| Home / End | 最初 / 最後のスライド |
| F | 全画面表示にする／やめる |
| Esc | 全画面ならやめる。全画面でなければプレゼンモードを終了 |

ボタンやトグルの見出しにキーボードでフォーカスを置いているときの Space は、その部品を押す。

## 表示する wiki を選ぶ（プレビュー・手元の開発）

`Host` で wiki が決まらないときは、次のように選ぶ。

| 動かし方 | 選び方 |
|---|---|
| プレビュー（`*.workers.dev`）、`pnpm preview` | 既定は `DEFAULT_WIKI`（`wrangler.toml` の `[vars]`。最初の wiki）。URL に `?wiki={key}` を付けて開くと、その wiki に切り替わる（Cookie に覚える） |
| `astro dev` | 環境変数 `WIKI={key}`（既定は最初の wiki）。`/p/...` などを、その wiki のページとして表示する |

## デプロイ

デプロイは Cloudflare の Workers Builds（Git 連携）：ルート `apps/site`、ビルドコマンド `pnpm install --frozen-lockfile && pnpm build`、デプロイコマンド `npx wrangler deploy`、ビルドの環境変数 `API_ORIGIN`（管理画面+API の Worker のオリジン）`EXPORT_TOKEN`（`/export/public` だけを読めるトークン）`SITE_BASE_DOMAIN`（`hatchery-works.com`）。Worker の実行時のシークレットは無い。手順は`docs/operations.md`「デプロイ」。

`pnpm preview` で、ビルド結果を Workers のランタイムで確認できる。そのままだと `wrangler.toml` の `routes` のホスト（本番）へ問い合わせてしまうので、`pnpm preview --port 4321 --local-upstream localhost:4321` のように、手元を指す `--local-upstream` を付ける。Worker を通ったかどうかは、応答の `x-frame-options`（Worker が付ける）の有無で見分けられる。
