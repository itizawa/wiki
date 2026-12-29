import { describe, expect, it } from "vitest";
import { createRoutineInput, isRoutineUrl, ROUTINE_NAME_MAX, updateRoutineInput } from "./routine";

const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_01-Ab/fire";

describe("isRoutineUrl（呼び出し先の URL）", () => {
  it("Routine の fire の URL だけを許す", () => {
    expect(isRoutineUrl(URL_OK)).toBe(true);
  });

  // ここを通すと、API のサーバーから別の相手（社内のアドレスなど）を叩けてしまう
  it.each([
    ["http", "http://api.anthropic.com/v1/claude_code/routines/trig_01/fire"],
    ["別のホスト", "https://example.com/v1/claude_code/routines/trig_01/fire"],
    ["似たホスト", "https://api.anthropic.com.example.com/v1/claude_code/routines/trig_01/fire"],
    ["ポートつき", "https://api.anthropic.com:8443/v1/claude_code/routines/trig_01/fire"],
    ["ユーザー名つき", "https://user@api.anthropic.com/v1/claude_code/routines/trig_01/fire"],
    ["パスワードつき", "https://:pass@api.anthropic.com/v1/claude_code/routines/trig_01/fire"],
    ["クエリつき", `${URL_OK}?a=1`],
    ["フラグメントつき", `${URL_OK}#a`],
    ["前に余分な経路", "https://api.anthropic.com/x/v1/claude_code/routines/trig_01/fire"],
    ["後ろに余分な経路", `${URL_OK}/x`],
    ["ID が無い", "https://api.anthropic.com/v1/claude_code/routines//fire"],
    ["ID が長すぎる", `https://api.anthropic.com/v1/claude_code/routines/${"a".repeat(129)}/fire`],
    ["URL ではない", "trig_01"],
    ["空", ""],
  ])("%s は許さない", (_, url) => {
    expect(isRoutineUrl(url)).toBe(false);
  });
});

describe("Routine の登録と変更", () => {
  it("前後の空白を落とし、名前・URL・トークンのどれも省けない", () => {
    expect(createRoutineInput.parse({ name: " 毎朝 ", url: ` ${URL_OK} `, token: " t " })).toEqual({ name: "毎朝", url: URL_OK, token: "t" });
    expect(createRoutineInput.safeParse({ name: " ", url: URL_OK, token: "t" }).success).toBe(false);
    expect(createRoutineInput.safeParse({ name: "毎朝", url: "https://example.com/", token: "t" }).success).toBe(false);
    expect(createRoutineInput.safeParse({ name: "毎朝", url: URL_OK, token: " " }).success).toBe(false);
  });

  it("名前は上限ちょうどまで", () => {
    const of = (length: number) => createRoutineInput.safeParse({ name: "あ".repeat(length), url: URL_OK, token: "t" }).success;
    expect(of(ROUTINE_NAME_MAX)).toBe(true);
    expect(of(ROUTINE_NAME_MAX + 1)).toBe(false);
  });

  it("変更は、どれか1つがあればよく、1つも無ければ受けない", () => {
    expect(updateRoutineInput.safeParse({ name: "毎晩" }).success).toBe(true);
    expect(updateRoutineInput.safeParse({ url: URL_OK }).success).toBe(true);
    expect(updateRoutineInput.safeParse({ token: "t" }).success).toBe(true);
    expect(updateRoutineInput.safeParse({}).success).toBe(false);
  });
});
