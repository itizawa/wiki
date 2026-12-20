import { describe, expect, it } from "vitest";
import { ADSENSE_SCRIPT, cspHash, GOOGLE_TAG_SCRIPT, INLINE_SCRIPTS, SIDEBAR_SCRIPT } from "./inlineScripts";

/** 埋め込みのスクリプトを、ブラウザの代わりの document・location・window で動かす */
function run(script: string, { dataset = {}, pathname = "/", storage = {} as Record<string, string> } = {}) {
  const appended: { async?: boolean; src?: string; crossOrigin?: string }[] = [];
  const attrs: Record<string, string> = {};
  const document = {
    currentScript: { dataset },
    createElement: () => ({}),
    head: { appendChild: (el: (typeof appended)[number]) => appended.push(el) },
    documentElement: { setAttribute: (name: string, value: string) => (attrs[name] = value) },
  };
  const window: { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void } = {};
  const localStorage = { getItem: (key: string) => storage[key] ?? null };
  new Function("document", "location", "window", "localStorage", script)(document, { pathname }, window, localStorage);
  return { appended, window, attrs };
}

describe("inline scripts", () => {
  it("hashes the content as CSP expects (sha256, base64)", () => {
    expect(cspHash("alert(1)")).toBe("sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=");
  });

  it("has the same content on every page (values that change come from data-* attributes)", () => {
    for (const script of INLINE_SCRIPTS) expect(script).not.toMatch(/G-|ca-pub-/);
  });

  it("restores the closed sidebar before drawing", () => {
    expect(run(SIDEBAR_SCRIPT, { storage: { "wiki:sidebar": "closed" } }).attrs).toEqual({ "data-sidebar-closed": "" });
    expect(run(SIDEBAR_SCRIPT).attrs).toEqual({});
  });

  it("sets up gtag and loads the Google tag with the measurement id from data-ga-id", () => {
    const { appended, window } = run(GOOGLE_TAG_SCRIPT, { dataset: { gaId: "G-SAMPLE1234" } });
    expect(appended).toEqual([{ async: true, src: "https://www.googletagmanager.com/gtag/js?id=G-SAMPLE1234" }]);
    expect(window.dataLayer?.map((args) => Array.from(args as ArrayLike<unknown>)[0])).toEqual(["js", "config"]);
  });

  it("does nothing under /u/ when data-skip-unlisted is set (the 404 page), and runs elsewhere", () => {
    const skipped = run(GOOGLE_TAG_SCRIPT, { dataset: { gaId: "G-SAMPLE1234", skipUnlisted: "" }, pathname: "/u/SecretKey/" });
    expect(skipped.appended).toEqual([]);
    expect(skipped.window.gtag).toBeUndefined();
    expect(run(GOOGLE_TAG_SCRIPT, { dataset: { gaId: "G-SAMPLE1234", skipUnlisted: "" }, pathname: "/p/x" }).appended).toHaveLength(1);
  });

  it("loads the AdSense code from data-src with crossorigin=anonymous", () => {
    const src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1234567890123456";
    expect(run(ADSENSE_SCRIPT, { dataset: { src } }).appended).toEqual([{ async: true, src, crossOrigin: "anonymous" }]);
  });
});
