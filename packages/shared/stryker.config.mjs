// @ts-check
// テストの抜けを探す StrykerJS（ミューテーションテスト）の設定。使い方は docs/operations.md

/** @type {import("@stryker-mutator/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  // pnpm では自動で見つからないことがあるので、名前で指定する
  plugins: ["@stryker-mutator/vitest-runner"],
  mutate: ["src/**/*.ts", "!src/**/*.test.ts"],
  // 前回の結果（reports/stryker-incremental.json）を使い、変えた所だけを調べ直す
  incremental: true,
  // パッケージの写しを作って、そこでテストを流す。cover.test.ts が ../../../apps の画像を読むので、
  // 既定の場所（packages/shared/.stryker-tmp）では見つからない。同じ深さになるよう、リポジトリの直下に置く
  tempDirName: "../../.stryker-tmp",
  reporters: ["clear-text", "progress", "html"],
  clearTextReporter: { logTests: false },
};
