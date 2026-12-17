import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { WRITING_GUIDE_FILES } from "../mcp/writingGuide";
import { setup } from "./harness";

let ctx: Awaited<ReturnType<typeof setup>>;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as typeof ctx;
});

const REDIRECT = "https://client.example/callback";

/** アプリの登録 → 認可の依頼 → 同意 → コードの引き換え、までを通して、アクセストークンを返す（oauth.test.ts と同じ流れ） */
async function connect(scope: string): Promise<string> {
  const registered = await ctx.app.request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "テストのアプリ", redirect_uris: [REDIRECT] }),
  });
  const client = (await registered.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope,
    resource: "http://admin.test/mcp",
  });
  const authorize = await ctx.app.request(`/oauth/authorize?${params}`);
  expect(authorize.status).toBe(302);
  const request = new URL(authorize.headers.get("location")!).searchParams.get("request")!;
  const decision = await ctx.call("POST", "/admin/oauth/request/decision", { request, approve: true, scopes: scope.split(" ") });
  expect(decision.status).toBe(200);
  const code = new URL(decision.body.redirectTo).searchParams.get("code")!;
  const token = await ctx.app.request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
  });
  expect(token.status).toBe(200);
  return ((await token.json()) as { access_token: string }).access_token;
}

async function mcp(token: string, method: string, params?: unknown) {
  const res = await ctx.app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

async function callTool(token: string, name: string, args: unknown) {
  const { result } = await mcp(token, "tools/call", { name, arguments: args });
  return { isError: result.isError as boolean, data: JSON.parse(result.content[0].text) };
}

describe("MCP get_writing_guide", () => {
  it("is offered with wiki.read, and the server tells clients to read it before writing", async () => {
    ctx = await setup();
    const token = await connect("wiki.read");
    const init = await mcp(token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.instructions).toContain("get_writing_guide");
    const tools = (await mcp(token, "tools/list")).result.tools as { name: string; inputSchema: { properties: { file: { enum: string[] } } } }[];
    const guide = tools.find((t) => t.name === "get_writing_guide")!;
    expect(guide).toBeDefined();
    expect(guide.inputSchema.properties.file.enum).toEqual(WRITING_GUIDE_FILES);
  });

  it("returns the yomiyasu guide with the wiki's usage notes and the license", async () => {
    ctx = await setup();
    const token = await connect("wiki.read");
    const { isError, data } = await callTool(token, "get_writing_guide", {});
    expect(isError).toBe(false);
    expect(data.source).toMatchObject({ repository: "https://github.com/nanaism/yomiyasu", license: "MIT" });
    expect(data.source.version).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(data.usage).toContain("bodyMd");
    // frontmatter（Claude Code 向けの name・allowed-tools）は外してある
    expect(data.guide.startsWith("# yomiyasu")).toBe(true);
    expect(data.guide).not.toContain("allowed-tools:");
    expect(data.files).toContain("references/doc-types/article.md");
    expect(data.license).toContain("MIT License");
  });

  it("returns a reference file by its path, and rejects unknown paths", async () => {
    ctx = await setup();
    const token = await connect("wiki.read");
    const ok = await callTool(token, "get_writing_guide", { file: "references/doc-types/article.md" });
    expect(ok.isError).toBe(false);
    expect(ok.data.file).toBe("references/doc-types/article.md");
    expect(ok.data.content.length).toBeGreaterThan(0);

    const bad = await callTool(token, "get_writing_guide", { file: "../../LICENSE" });
    expect(bad.isError).toBe(true);
    expect(bad.data.error.code).toBe("invalid_input");
  });
});
