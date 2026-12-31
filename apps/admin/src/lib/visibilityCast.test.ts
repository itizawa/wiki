import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("..", import.meta.url));
const files = globSync("**/*.{ts,tsx}", { cwd: src }).filter((f) => !/\.test\.tsx?$/.test(f));

// 公開範囲の型（Visibility）を守るための、コードの書き方の検査（lint）。画面は動かさず、ソースの文字だけを見る。
// `as Visibility` と書くと、"privat" のような打ち間違いも正しい値として通り、型チェックで気づけなくなる。
describe("公開範囲（Visibility）の書き方", () => {
  it("as Visibility で型チェックを黙らせない（変数や項目の型を Visibility にする）", () => {
    // 1つも読めていないのに合格しないように
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.flatMap((file) =>
      readFileSync(join(src, file), "utf8")
        .split("\n")
        .flatMap((line, i) => (/\bas\s+Visibility\b/.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])),
    );
    expect(offenders).toEqual([]);
  });
});
