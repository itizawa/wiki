import { describe, expect, it } from "vitest";
import { inviteStatus, inviteTokenInput } from "./users";

describe("inviteStatus（招待の状態）", () => {
  const now = new Date("2026-12-29T00:00:00Z");
  const invite = (over: Partial<Parameters<typeof inviteStatus>[0]> = {}) => ({ usedAt: null, revokedAt: null, expiresAt: "2026-12-30T00:00:00Z", ...over });

  it("期限の前なら使え、期限ちょうどからは使えない", () => {
    expect(inviteStatus(invite(), now)).toBe("active");
    expect(inviteStatus(invite({ expiresAt: new Date(now.getTime() + 1) }), now)).toBe("active");
    expect(inviteStatus(invite({ expiresAt: now }), now)).toBe("expired");
    expect(inviteStatus(invite({ expiresAt: "2026-12-28T23:59:59Z" }), now)).toBe("expired");
  });

  it("使用済み・無効は、期限の前でも後でも、そのまま出す", () => {
    for (const expiresAt of ["2026-12-30T00:00:00Z", "2026-12-01T00:00:00Z"]) {
      expect(inviteStatus(invite({ usedAt: "2026-12-02T00:00:00Z", expiresAt }), now)).toBe("used");
      expect(inviteStatus(invite({ revokedAt: "2026-12-02T00:00:00Z", expiresAt }), now)).toBe("revoked");
    }
  });
});

describe("inviteTokenInput（招待リンクの値）", () => {
  it("空と、長すぎる値は受けない", () => {
    expect(inviteTokenInput.safeParse({ token: "a".repeat(200) }).success).toBe(true);
    expect(inviteTokenInput.safeParse({ token: "" }).success).toBe(false);
    expect(inviteTokenInput.safeParse({ token: "a".repeat(201) }).success).toBe(false);
    expect(inviteTokenInput.safeParse({}).success).toBe(false);
  });
});
