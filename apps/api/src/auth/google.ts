import { isRecord } from "@wiki/shared";
import { createRemoteJWKSet, jwtVerify } from "jose";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const jwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

/** sub は Google のアカウント ID（メールアドレスが変わっても同じ）。名前は表示用 */
export type GoogleIdentity = { sub: string; email: string; emailVerified: boolean; name: string | null; picture?: string | null };

/** Google OIDC。テストでは差し替えられるようにインターフェース化している。 */
export type GoogleOidc = {
  authorizationUrl(params: { state: string; nonce: string }): string;
  exchangeCode(params: { code: string; nonce: string }): Promise<GoogleIdentity>;
};

export function createGoogleOidc(opts: { clientId: string; clientSecret: string; redirectUri: string }): GoogleOidc {
  return {
    authorizationUrl({ state, nonce }) {
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        client_id: opts.clientId,
        redirect_uri: opts.redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        nonce,
        prompt: "select_account",
      }).toString();
      return url.toString();
    },
    async exchangeCode({ code, nonce }) {
      const res = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
          redirect_uri: opts.redirectUri,
          grant_type: "authorization_code",
        }),
      });
      if (!res.ok) throw new Error(`google token exchange failed: ${res.status}`);
      const body: unknown = await res.json();
      if (!isRecord(body) || typeof body.id_token !== "string" || !body.id_token) throw new Error("google token response has no id_token");
      const { payload } = await jwtVerify(body.id_token, jwks, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: opts.clientId,
      });
      if (payload.nonce !== nonce) throw new Error("nonce mismatch");
      if (typeof payload.sub !== "string") throw new Error("id_token has no sub");
      if (typeof payload.email !== "string") throw new Error("id_token has no email");
      return {
        sub: payload.sub,
        email: payload.email.toLowerCase(),
        emailVerified: payload.email_verified === true,
        name: typeof payload.name === "string" && payload.name ? payload.name : null,
        picture: httpsUrlOrNull(payload.picture),
      };
    },
  };
}

/** 画像の URL は、https: で始まるものだけを受け取る（http: や javascript: などは捨てる）。 */
export function httpsUrlOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}
