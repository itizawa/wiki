import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JobError, parseJob, parseUrlList, readInput } from "./job.ts";

const ok = {
  runId: "run-1",
  wikiKey: "wiki",
  articlePageId: "p1",
  scriptPageId: "p2",
  title: "題名",
  description: "説明",
  script: "話します。",
  audioUrl: "https://admin.example/audio/a?exp=1&sig=2",
  imageUrls: '["https://i.example/1.png"]',
};

describe("parseJob", () => {
  it("入力を型にする", () => {
    const job = parseJob(ok);
    expect(job.runId).toBe("run-1");
    expect(job.imageUrls).toEqual(["https://i.example/1.png"]);
    expect(job.thumbnailUrl).toBeNull();
  });
  it("必須の入力が空なら断る", () => {
    expect(() => parseJob({ ...ok, script: "" })).toThrow(JobError);
    expect(() => parseJob({ ...ok, audioUrl: undefined })).toThrow(/audioUrl/);
  });
  it("runId は、ファイル名・キャッシュのキーに使える形だけ", () => {
    expect(() => parseJob({ ...ok, runId: "../x" })).toThrow(/runId/);
  });
  it("音声の URL は https だけ", () => {
    expect(() => parseJob({ ...ok, audioUrl: "http://a.example/x" })).toThrow(/https/);
    expect(() => parseJob({ ...ok, audioUrl: "file:///etc/passwd" })).toThrow();
  });
});

describe("parseUrlList", () => {
  it("JSON の配列も、1行に1つも受ける。空は空", () => {
    expect(parseUrlList("")).toEqual([]);
    expect(parseUrlList("https://a.example/1.png\n\n https://a.example/2.png ")).toEqual(["https://a.example/1.png", "https://a.example/2.png"]);
    expect(() => parseUrlList("[1]")).toThrow(JobError);
    expect(() => parseUrlList("http://a.example/1.png")).toThrow(/https/);
  });
});

describe("readInput", () => {
  const withEvent = async (text: string, run: (path: string) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), "video-event-"));
    try {
      const path = join(dir, "event.json");
      await writeFile(path, text, "utf8");
      await run(path);
    } finally {
      await rm(dir, { recursive: true });
    }
  };

  it("Actions のイベントのファイルから読む", async () => {
    await withEvent(JSON.stringify({ inputs: ok, ref: "refs/heads/main" }), async (path) => {
      expect(parseJob(await readInput({ GITHUB_EVENT_PATH: path })).script).toBe("話します。");
    });
  });
  it("JOB_JSON があれば、そちらを使う（手元の確認用）", async () => {
    expect(await readInput({ JOB_JSON: JSON.stringify(ok), GITHUB_EVENT_PATH: "/無い" })).toEqual(ok);
  });
  it("読めないときのメッセージに、中身を入れない", async () => {
    await expect(readInput({ JOB_JSON: "ひみつの台本" })).rejects.toThrow(/^環境変数 JOB_JSON が JSON として読めない$/);
    await expect(readInput({})).rejects.toThrow(JobError);
  });
});

describe("video.yml", () => {
  it("runId のほかの入力を、ログに出る場所（env・run など）に書かない", async () => {
    const yml = await readFile(join(import.meta.dirname, "../../../.github/workflows/video.yml"), "utf8");
    const used = [...yml.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1]!.trim()).filter((e) => /\binputs\b|github\.event\b|toJSON/i.test(e));
    expect(new Set(used)).toEqual(new Set(["inputs.runId"]));
  });
});

describe("知らない形の入力", () => {
  it("配列や null は、オブジェクトではないと断る", () => {
    for (const odd of [null, undefined, [], "x", 1]) expect(() => parseJob(odd)).toThrow("入力がオブジェクトではない");
  });
  it("画像の URL の配列に文字列でないものが混ざっていたら断る", () => {
    for (const odd of ["[1]", '["https://i.example/1.png",null]', "[[]]"]) expect(() => parseUrlList(odd)).toThrow("文字列の配列ではない");
  });
  it("イベントのファイルが JSON のオブジェクトでなければ、入力が無いものとして扱う", async () => {
    const dir = await mkdtemp(join(tmpdir(), "job-"));
    try {
      const file = join(dir, "event.json");
      for (const odd of ["null", "[]", '"x"', "{}"]) {
        await writeFile(file, odd, "utf8");
        expect(await readInput({ GITHUB_EVENT_PATH: file })).toBeUndefined();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
