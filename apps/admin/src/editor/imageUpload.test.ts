import type { Node } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { editorExtensions } from "./extensions";
import { cancelUpload, finishUpload, ImageUpload, startUpload } from "./imageUpload";

/** `pos` に画像を count 枚同時に貼る。`finish(1)` で、1枚目のアップロードが終わったことにする。空の `md` は、空の段落だけの本文 */
function paste(md: string, count: number, pos: (doc: Node) => number = () => 1) {
  const content = md ? { content: md, contentType: "markdown" as const } : { content: { type: "doc", content: [{ type: "paragraph" }] } };
  const editor = new Editor({ element: null, extensions: [...editorExtensions, ImageUpload], ...content });
  // 画面に付いていないエディタの state には、拡張のプラグインが入っていない
  let state = EditorState.create({ doc: editor.state.doc, plugins: editor.extensionManager.plugins });
  const dispatch = (tr: Transaction) => void (state = state.apply(tr));
  const at = pos(state.doc);
  const ids = Array.from({ length: count }, () => {
    const { id, tr } = startUpload(state, at);
    dispatch(tr);
    return id;
  });
  return {
    state: () => state,
    dispatch,
    finish: (n: number) => dispatch(finishUpload(state, ids[n - 1]!, editor.schema.nodes.image!.create({ src: `#${n}` }))),
    fail: (n: number) => dispatch(cancelUpload(state, ids[n - 1]!)),
    /** 文字と画像を、本文に出てくる順に */
    content: () => {
      const out: string[] = [];
      state.doc.descendants((node) => {
        if (node.isText) out.push(node.text!);
        if (node.type.name === "image") out.push(node.attrs.src as string);
      });
      return out;
    },
  };
}

const ORDERS = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];

describe("画像を同時に貼る", () => {
  it.each(ORDERS)("空の段落に3枚：%d・%d・%d の順に終わっても、全部が貼った順に入る", (...order) => {
    const { finish, content, state } = paste("", 3);
    for (const n of order) finish(n);
    expect(content()).toEqual(["#1", "#2", "#3"]);
    // 貼った空の段落は残らない
    expect(state().doc.firstChild!.type.name).toBe("image");
  });

  it.each(ORDERS)("文字の途中に3枚：%d・%d・%d の順に終わっても、文字の間に貼った順に入る", (...order) => {
    const { finish, content } = paste("前後", 3, () => 2);
    for (const n of order) finish(n);
    expect(content()).toEqual(["前", "#1", "#2", "#3", "後"]);
  });

  it.each(ORDERS)("文字の末尾に3枚：%d・%d・%d", (...order) => {
    const { finish, content } = paste("前", 3, () => 2);
    for (const n of order) finish(n);
    expect(content()).toEqual(["前", "#1", "#2", "#3"]);
  });

  it.each(ORDERS)("箇条書きの空の項目に3枚：%d・%d・%d", (...order) => {
    const { finish, content } = paste("- 項目\n- ", 3, (doc) => {
      let pos = 0;
      doc.descendants((node, p) => {
        if (node.type.name === "paragraph" && node.childCount === 0) pos = p + 1;
      });
      expect(pos).toBeGreaterThan(0);
      return pos;
    });
    for (const n of order) finish(n);
    expect(content()).toEqual(["項目", "#1", "#2", "#3"]);
  });

  it("1枚が失敗しても、残りは入る", () => {
    const { finish, fail, content } = paste("", 3);
    finish(1);
    fail(2);
    finish(3);
    expect(content()).toEqual(["#1", "#3"]);
  });

  it("アップロード中に同じ段落へ書いた文字は消さない", () => {
    const { state, dispatch, finish, content } = paste("", 2);
    dispatch(state().tr.insertText("書いた", 1));
    finish(2);
    finish(1);
    expect([...content()].sort()).toEqual(["#1", "#2", "書いた"]);
    expect(content().indexOf("#1")).toBeLessThan(content().indexOf("#2"));
  });

  it("アップロード中に貼った場所ごと消したら、入れない", () => {
    const { state, dispatch, finish, content } = paste("消す\n\n残す", 2, () => 3);
    dispatch(state().tr.delete(0, state().doc.firstChild!.nodeSize));
    finish(1);
    finish(2);
    expect(content()).toEqual(["残す"]);
  });
});
