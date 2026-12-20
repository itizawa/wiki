import { OAUTH_SCOPES, type OAuthScope } from "@wiki/shared";
import { describe, expect, it } from "vitest";
import { defaultCheckedScopes } from "./ConsentPage";

const ALL = Object.keys(OAUTH_SCOPES) as OAuthScope[];

describe("/consent の既定のチェック", () => {
  it("すべて依頼されても、読む・書く・編集リクエストだけにチェックが付く", () => {
    expect(defaultCheckedScopes(ALL)).toEqual(["wiki.read", "wiki.write", "wiki.suggest"]);
  });

  it("削除・公開と予約・wiki の設定・非公開のページは、依頼されていても既定で外れている", () => {
    const checked = defaultCheckedScopes(ALL);
    for (const scope of ["wiki.delete", "wiki.publish", "wiki.admin", "wiki.private"] as const) {
      expect(checked, scope).not.toContain(scope);
    }
  });

  it("依頼されていないスコープには、チェックを付けない", () => {
    expect(defaultCheckedScopes(["wiki.read", "wiki.delete"])).toEqual(["wiki.read"]);
  });
});
