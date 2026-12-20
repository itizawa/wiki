#!/usr/bin/env node
// yomiyasu（https://github.com/nanaism/yomiyasu）の指示書を取り込み、MCP の get_writing_guide が返す文を作り直す。
//   node scripts/update-yomiyasu.mjs v3.5.1
// 指定したタグを一時フォルダへ clone し、SKILL.md と references/ の Markdown とライセンスを
// apps/api/src/mcp/yomiyasu.generated.ts に書き出す（.md のまま置くと、Workers の bundle に入らず、deploy.yml の paths-ignore にも掛かるため）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/nanaism/yomiyasu";
const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  console.error("使い方: node scripts/update-yomiyasu.mjs <タグ（例: v3.5.1）>");
  process.exit(1);
}

const out = fileURLToPath(new URL("../apps/api/src/mcp/yomiyasu.generated.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yomiyasu-"));
try {
  execFileSync("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", tag, REPO, dir], { stdio: "inherit" });
  const commit = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const read = (p) => readFileSync(join(dir, p), "utf8").replace(/\r\n/g, "\n");

  const skill = read("skills/yomiyasu/SKILL.md");
  const version = /^\s*version:\s*"?([^"\n]+)"?/m.exec(skill)?.[1];
  if (`v${version}` !== tag) throw new Error(`SKILL.md の版（${version}）がタグ（${tag}）と合わない`);
  // 先頭の frontmatter（Claude Code 向けの name・description・allowed-tools）は外す
  const guide = skill.replace(/^---\n[\s\S]*?\n---\n+/, "");

  const references = {};
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".md")) references[relative(dir, p).split(sep).join("/")] = read(relative(dir, p));
    }
  };
  walk(join(dir, "references"));

  const body = [
    "// このファイルは scripts/update-yomiyasu.mjs が作る。手で直さない。",
    `// 出典: ${REPO}（${tag}、${commit}）。MIT License（下の YOMIYASU_LICENSE）。`,
    "",
    "/** 取り込んだ yomiyasu の版 */",
    `export const YOMIYASU_SOURCE = ${JSON.stringify({ repository: REPO, version: tag, commit })} as const;`,
    "",
    "/** yomiyasu の指示書（skills/yomiyasu/SKILL.md。frontmatter を外したもの） */",
    `export const YOMIYASU_GUIDE: string = ${JSON.stringify(guide)};`,
    "",
    "/** 指示書から読むよう書かれている参考資料（references/ の Markdown。キーはリポジトリの中のパス） */",
    `export const YOMIYASU_REFERENCES: Record<string, string> = ${JSON.stringify(references, null, 2)};`,
    "",
    "/** yomiyasu のライセンス（LICENSE と、同梱の UNICODE-LICENSE.txt） */",
    `export const YOMIYASU_LICENSE: string = ${JSON.stringify(`${read("LICENSE")}\n${read("UNICODE-LICENSE.txt")}`)};`,
    "",
  ].join("\n");
  writeFileSync(out, body);
  console.log(`${relative(process.cwd(), out)} を ${tag}（${commit.slice(0, 7)}）で書き直した（参考資料 ${Object.keys(references).length} 件）`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
