import { matchChildren, matchTile } from "@wiki/shared";

/** リンク先の書き換え。`label` は、URL だけが書かれていたとき（文字の無いリンク）に、リンクの文字にするもの。null なら URL だけのものは変えない */
export type ResolvedLink = { href: string; label: string | null };
/** リンク先を受け取り、書き換えるなら新しい行き先を返す。null なら変えない */
export type ResolveLink = (href: string) => ResolvedLink | null;

/**
 * 本文（Markdown）のリンクと画像の行き先を書き換える。それ以外の文字は、1文字も変えない。
 * 見るのは `[文字](行き先)`・`![説明](行き先)`・参照の定義（`[名前]: 行き先`）・HTML の `src` と `href`・URL だけを書いたもの。
 * コードブロック・インラインコードの中と、独自の記法の行（`@tile` `@children`）は変えない。
 */
export function rewriteMarkdownLinks(md: string, resolve: ResolveLink): string {
  let out = "";
  let last = 0;
  for (const [start, end] of textRanges(md)) {
    out += md.slice(last, start) + rewriteInline(md.slice(start, end), resolve);
    last = end;
  }
  return out + md.slice(last);
}

/** 行の先頭の字下げの幅（タブは4の倍数まで進める）と、字下げを除いた残り。 */
function splitIndent(text: string, column = 0): { indent: number; rest: string } {
  let at = column;
  let i = 0;
  for (; i < text.length; i++) {
    if (text[i] === " ") at++;
    else if (text[i] === "\t") at += 4 - (at % 4);
    else break;
  }
  return { indent: at - column, rest: text.slice(i) };
}

/** 行の先頭の引用（`>`）を、多くても max 段まで外す。`base` より4つ以上字下げした `>` は、引用ではなくコード。 */
function stripQuotes(line: string, max: number, base: number): { depth: number; rest: string } {
  let depth = 0;
  let rest = line;
  while (depth < max) {
    const { indent, rest: text } = splitIndent(rest);
    if (text[0] !== ">" || indent - base >= 4) break;
    rest = text.slice(text[1] === " " ? 2 : 1);
    depth++;
  }
  return { depth, rest };
}

const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/;
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/;
const THEMATIC_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/**
 * 本文のうち、リンクを読む範囲（コードブロックと独自の記法の行を除いたもの）を、段落・見出し・リストの項目・表の行ごとに返す。
 * ごとに分けるのは、閉じていない「`」が、次の段落の「`」とつながってコードに見えないようにするため。
 */
function textRanges(md: string): [number, number][] {
  const ranges: [number, number][] = [];
  let open = -1;
  const flush = (end: number) => {
    if (open >= 0) ranges.push([open, end]);
    open = -1;
  };

  let fence: { mark: string; depth: number; base: number } | null = null;
  let inPre = false;
  let quoteDepth = 0;
  /** 開いているリストの項目の、中身が始まる桁 */
  let items: number[] = [];
  /** この行から新しい段落が始まりうるか（前の行が空か、コードか、記法の行） */
  let fresh = true;

  let offset = 0;
  for (const raw of md.split("\n")) {
    const start = offset;
    offset += raw.length + 1;
    const line = raw.replace(/\r$/, "");

    if (inPre) {
      if (/<\/pre>/i.test(line)) inPre = false;
      continue;
    }
    if (fence) {
      const { depth, rest } = stripQuotes(line, fence.depth, fence.base);
      const { indent, rest: text } = splitIndent(rest);
      // 引用やリストの項目が終わったら、閉じていないコードブロックもそこで終わる（この行は、ふつうの行として読む）
      if (depth === fence.depth && (text === "" || indent >= fence.base)) {
        const close = FENCE.exec(text)?.[1];
        if (close && close[0] === fence.mark[0] && close.length >= fence.mark.length && text.slice(close.length).trim() === "") fence = null;
        continue;
      }
      fence = null;
    }

    const { depth, rest } = stripQuotes(line, Infinity, items.at(-1) ?? 0);
    let { indent, rest: text } = splitIndent(rest);
    if (text === "") {
      flush(start);
      fresh = true;
      continue;
    }
    if (depth !== quoteDepth) {
      // 引用が深くなれば新しい段落。浅くなっただけなら、前の段落の続きのこともある
      if (depth > quoteDepth || fresh) {
        flush(start);
        items = [];
        fresh = true;
      }
      quoteDepth = depth;
    }
    if (fresh || LIST_MARKER.test(text) || text[0] === "#") while (items.length > 0 && indent < items.at(-1)!) items.pop();

    let code = fresh && indent - (items.at(-1) ?? 0) >= 4;
    if (!code && THEMATIC_BREAK.test(text)) {
      flush(start);
      fresh = true;
      continue;
    }
    // リストの項目の始まり（`- - 文字` のように重なることもある）
    for (let m = LIST_MARKER.exec(text); !code && m && indent - (items.at(-1) ?? 0) < 4; m = LIST_MARKER.exec(text)) {
      flush(start);
      const column = indent + m[0].length;
      const next = splitIndent(text.slice(m[0].length), column);
      code = next.indent > 4 && next.rest !== "";
      items.push(column + (code || next.rest === "" ? 1 : next.indent));
      indent = column + next.indent;
      text = next.rest;
    }
    if (code) {
      flush(start);
      fresh = true;
      continue;
    }

    const opened = FENCE.exec(text)?.[1];
    if (opened) {
      flush(start);
      fence = { mark: opened, depth, base: items.at(-1) ?? 0 };
      fresh = true;
      continue;
    }
    if (/^<pre[\s>]/i.test(text)) {
      flush(start);
      inPre = !/<\/pre>/i.test(text);
      fresh = true;
      continue;
    }
    if (matchTile(text) || matchChildren(text)) {
      flush(start);
      fresh = true;
      continue;
    }
    // 見出しと表の行は、1行で1つ
    const single = /^#{1,6}(?:[ \t]|$)/.test(text) || text[0] === "|";
    if (single) flush(start);
    if (open < 0) open = start;
    if (single) flush(start + raw.length);
    fresh = single;
  }
  flush(md.length);
  return ranges;
}

const TAG = /<\/?[a-z][^<>]*>/iy;
const AUTOLINK = /<(https?:\/\/[^\s<>]+)>/iy;
const TARGET = /\(\s*(?:<([^<>\n]*)>|((?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*))((?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\))/y;
const DEFINITION = /:\s*(?:<([^<>\n]*)>|(\S+))/y;
const BARE_URL = /https?:\/\/[a-z0-9\-._~:/?#@!$&*+,;=%]+/iy;

const matchAt = (re: RegExp, text: string, at: number) => {
  re.lastIndex = at;
  return re.exec(text);
};

/** インラインコード（始まり → 終わり）と、かっこの組（`[` → `]`）の位置。前から1回だけ読んで作る。 */
function scanPairs(text: string): { codes: Map<number, number>; brackets: Map<number, number> } {
  const codes = new Map<number, number>();
  const brackets = new Map<number, number>();
  // 「`」の並びの位置を、長さごとに前から並べたもの
  const runs = new Map<number, number[]>();
  for (const m of text.matchAll(/`+/g)) {
    const same = runs.get(m[0].length);
    if (same) same.push(m.index);
    else runs.set(m[0].length, [m.index]);
  }
  const stack: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
    } else if (ch === "`") {
      let length = 1;
      while (text[i + length] === "`") length++;
      const same = runs.get(length) ?? [];
      while (same.length > 0 && same[0]! <= i) same.shift();
      const close = same[0];
      if (close === undefined) {
        i += length;
      } else {
        codes.set(i, close + length);
        i = close + length;
      }
    } else if (ch === "<") {
      i += (matchAt(AUTOLINK, text, i) ?? matchAt(TAG, text, i))?.[0].length ?? 1;
    } else {
      if (ch === "[") stack.push(i);
      else if (ch === "]" && stack.length > 0) brackets.set(stack.pop()!, i);
      i++;
    }
  }
  return { codes, brackets };
}

/** リンクの文字に使えるよう、Markdown の記号をエスケープする。 */
const escapeLabel = (label: string) => label.replace(/[\\`*_[\]<>~|]/g, "\\$&");

/** Markdown の行き先に書かれた `\` のエスケープを戻す。 */
const unescapeTarget = (target: string) => target.replace(/\\([!-/:-@[-`{-~])/g, "$1");

function rewriteInline(text: string, resolve: ResolveLink): string {
  const { codes, brackets } = scanPairs(text);

  /** `inLink`：リンクの文字の中か。URL だけのものを、リンクの中でさらにリンクにしない */
  const render = (from: number, to: number, inLink: boolean): string => {
    let out = "";
    let i = from;
    const copy = (length: number) => {
      out += text.slice(i, i + length);
      i += length;
    };
    const bareLink = (url: string, length: number) => {
      const found = inLink ? null : resolve(url);
      if (!found || found.label === null) return copy(length);
      out += `[${escapeLabel(found.label)}](${found.href})`;
      i += length;
    };

    while (i < to) {
      const ch = text[i]!;
      if (ch === "\\") {
        copy(2);
      } else if (ch === "`") {
        const end = codes.get(i);
        if (end !== undefined) copy(end - i);
        else while (i < to && text[i] === "`") copy(1);
      } else if (ch === "<") {
        const auto = matchAt(AUTOLINK, text, i);
        const tag = auto ? null : matchAt(TAG, text, i);
        if (auto) {
          bareLink(auto[1]!, auto[0].length);
        } else if (tag) {
          out += tag[0].replace(/(\s(?:src|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (all, name: string, double?: string, single?: string) => {
            const found = resolve(double ?? single ?? "");
            return found ? `${name}"${found.href}"` : all;
          });
          i += tag[0].length;
        } else {
          copy(1);
        }
      } else if (ch === "[" && brackets.has(i)) {
        const close = brackets.get(i)!;
        const target = matchAt(TARGET, text, close + 1);
        const lineStart = /(?:^|\n)[\s>]*$/.test(text.slice(Math.max(0, text.lastIndexOf("\n", i)), i));
        const definition = !target && lineStart && text[i + 1] !== "^" ? matchAt(DEFINITION, text, close + 1) : null;
        if (target) {
          const found = resolve(unescapeTarget(target[1] ?? target[2] ?? ""));
          out += `[${render(i + 1, close, true)}]`;
          out += found ? `(${found.href}${target[3]!}` : target[0];
          i = close + 1 + target[0].length;
        } else if (definition) {
          const written = definition[1] ?? definition[2]!;
          const found = resolve(unescapeTarget(written));
          out += text.slice(i, close + 1);
          out += found ? `: ${found.href}` : definition[0];
          i = close + 1 + definition[0].length;
        } else {
          copy(1);
        }
      } else if ((ch === "h" || ch === "H") && !/[a-z0-9]/i.test(text[i - 1] ?? "")) {
        const url = matchAt(BARE_URL, text, i)?.[0].replace(/[.,:;!?*_~]+$/, "");
        if (url) bareLink(url, url.length);
        else copy(1);
      } else {
        copy(1);
      }
    }
    return out;
  };
  return render(0, text.length, false);
}
