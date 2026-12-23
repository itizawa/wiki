/** ページを1つの Markdown 文書にする（タイトルを先頭の見出しにする）。 */
export function toMarkdownDocument(title: string, bodyMd: string): string {
  const body = bodyMd.trim();
  return `# ${title.trim() || "無題"}\n${body ? `\n${body}\n` : ""}`;
}

/** ダウンロードするファイルの名前。ファイル名に使えない文字は「-」にする。 */
export function markdownFileName(title: string): string {
  const base = title
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 80);
  return `${base || "無題"}.md`;
}

/** ブラウザに、ファイルとしてダウンロードさせる。 */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // すぐに消すと、大きなファイルで保存が始まる前に無くなるブラウザがある
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
