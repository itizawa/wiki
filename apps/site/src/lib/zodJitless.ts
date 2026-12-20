// zod（@wiki/shared の型の確かめに使う）は、初めて値を確かめるときに `new Function` が使えるかを試す。
// CSP の script-src に 'unsafe-eval' は無いので、試すだけで CSP の違反になる（例外は zod の中で握りつぶされ、動きは変わらない）。
// ブラウザでは試させない（jitless）。zod は globalThis.__zod_globalConfig を設定として読むので、zod より先に読み込む
const zodGlobal = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
(zodGlobal.__zod_globalConfig ??= {}).jitless = true;

export {};
