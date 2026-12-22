import { Extension, type Editor } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { api, errorMessage } from "../lib/api";
import { imageFileProblem } from "./imageFile";

/** 貼り付け・ドロップされたもののうち、画像のファイル。画像が無ければ空（文字などの貼り付けはふつうに扱う） */
export function imageFiles(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}

/** アップロード中の1枚。同じ位置に並ぶものは、入れ始めた順（`order`）に入れる */
type Upload = { order: number };
type Meta = { add?: { id: Upload; pos: number }[]; remove?: Upload[] };

const key = new PluginKey<DecorationSet>("imageUpload");
let uploads = 0;

/** アップロード中の画像の目印（編集で位置がずれても追いかける）。`pos` を渡すと、その位置にあるものだけ */
const placeholders = (state: EditorState, pos?: number) =>
  (key.getState(state)?.find(pos, pos) ?? []).filter((d) => pos === undefined || d.from === pos).map((d) => ({ id: d.spec.id as Upload, pos: d.from }));

/** 目印を置く */
export function startUpload(state: EditorState, pos: number): { id: Upload; tr: Transaction } {
  const id: Upload = { order: uploads++ };
  return { id, tr: state.tr.setMeta(key, { add: [{ id, pos }] } satisfies Meta) };
}

/** 目印を外すだけで、何も入れない */
export const cancelUpload = (state: EditorState, id: Upload) => state.tr.setMeta(key, { remove: [id] } satisfies Meta);

/**
 * 目印を外し、その位置に画像を入れる。目印のあった段落ごと消されていたら、入れない。
 * 空の段落は画像と入れ替わるので、同じ段落にあるほかの目印も一緒に消える（画像を2枚同時に貼ったときの2枚目など）。
 * それらを、入れ始めた順に画像の前か後ろへ置き直す。どの順にアップロードが終わっても、画像は貼った順に並ぶ。
 */
export function finishUpload(state: EditorState, id: Upload, image: Node): Transaction {
  const pos = placeholders(state).find((p) => p.id === id)?.pos;
  if (pos === undefined) return cancelUpload(state, id);
  const others = placeholders(state, pos).filter((p) => p.id !== id);

  const $pos = state.doc.resolve(pos);
  const { parent } = $pos;
  let [from, to] = [pos, pos];
  if (parent.isTextblock && !parent.type.spec.code && parent.childCount === 0) {
    to = pos + 1;
    // 箇条書きの項目のように、先頭に段落が要る場所では、空の段落を残してその後ろに入れる
    const replaceable = $pos.node(-1).canReplaceWith($pos.index(-1), $pos.index(-1) + 1, image.type);
    from = replaceable ? pos - 1 : to;
  }
  const tr = state.tr.replaceWith(from, to, image);

  // 段落の途中や末尾では、段落を分けたり端を詰めたりして入るので、入った場所は計算せずに探す
  let at: number | undefined;
  tr.doc.descendants((node, nodePos) => {
    if (node === image) at = nodePos;
  });
  if (at === undefined) return tr.setMeta(key, { remove: [id] } satisfies Meta);
  const start = at;
  const end = at + image.nodeSize;
  tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
  return tr.setMeta(key, {
    remove: [id, ...others.map((o) => o.id)],
    add: others.map((o) => ({ id: o.id, pos: o.id.order < id.order ? start : end })),
  } satisfies Meta);
}

function placeholder(): HTMLElement {
  const el = document.createElement("span");
  el.className = "image-uploading";
  el.setAttribute("role", "status");
  el.textContent = "画像をアップロード中…";
  return el;
}

/**
 * 画像をアップロードして、pos の位置に入れる。アップロードの間は、その位置に「アップロード中」の目印を出す。
 * 失敗したら目印を消して onError に理由を渡す。
 */
export function uploadImages(editor: Editor, files: File[], pos: number, onError: (message: string) => void) {
  for (const file of files) {
    const problem = imageFileProblem(file);
    if (problem) {
      onError(problem);
      continue;
    }
    const { id, tr } = startUpload(editor.state, pos);
    editor.view.dispatch(tr);
    api.uploadImage(file).then(
      ({ url }) => {
        if (editor.isDestroyed) return;
        const image = editor.schema.nodes.image!.create({ src: url, alt: "" });
        editor.view.dispatch(finishUpload(editor.state, id, image));
      },
      (err: unknown) => {
        if (!editor.isDestroyed) editor.view.dispatch(cancelUpload(editor.state, id));
        onError(`画像をアップロードできませんでした。${errorMessage(err)}`);
      },
    );
  }
}

export type ImageUploadOptions = { onError: (message: string) => void };

/** 画像の貼り付けとドラッグ＆ドロップで、アップロードして本文に入れる。 */
export const ImageUpload = Extension.create<ImageUploadOptions>({
  name: "imageUpload",
  addOptions() {
    return { onError: () => {} };
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    const onError = (message: string) => this.options.onError(message);
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            let next = set.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(key) as Meta | undefined;
            if (meta?.remove) next = next.remove(next.find(undefined, undefined, (spec) => meta.remove!.includes(spec.id as Upload)));
            if (meta?.add) next = next.add(tr.doc, meta.add.map(({ id, pos }) => Decoration.widget(pos, placeholder, { id, side: id.order })));
            return next;
          },
        },
        props: {
          decorations(state) {
            return key.getState(state);
          },
          handlePaste(view, event) {
            const files = imageFiles(event.clipboardData);
            if (files.length === 0) return false;
            event.preventDefault();
            uploadImages(editor, files, view.state.selection.from, onError);
            return true;
          },
          handleDrop(view, event, _slice, moved) {
            if (moved) return false;
            const files = imageFiles(event.dataTransfer);
            if (files.length === 0) return false;
            event.preventDefault();
            const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
            uploadImages(editor, files, pos, onError);
            return true;
          },
        },
      }),
    ];
  },
});
