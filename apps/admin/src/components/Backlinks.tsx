import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { useQuery } from "@tanstack/react-query";
import type { Backlink } from "@wiki/shared";
import { api } from "../lib/api";
import { pageLink } from "../lib/wiki";
import { visibilityLabel } from "../routes/PagesPage";
import { DataList, type DataListColumn } from "./DataList";
import { RouterLink, StatusChip } from "./ui";

const columns: DataListColumn<Backlink>[] = [
  {
    key: "title",
    width: "minmax(0, 1fr)",
    sx: { overflowWrap: "anywhere" },
    render: (p) => (
      <RouterLink {...pageLink(p.id)}>
        {p.icon && <span aria-hidden>{p.icon} </span>}
        {p.title}
      </RouterLink>
    ),
  },
  {
    key: "visibility",
    width: "max-content",
    align: "right",
    render: (p) => <StatusChip status={p.visibility} label={visibilityLabel[p.visibility]} />,
  },
];

/**
 * 編集画面の本文の下に出す、「このページにリンクしているページ」の一覧。
 * 非公開のページからのリンクも出す（公開サイトの同じ名前の欄は、公開ページだけ）。1件も無ければ、見出しごと出さない。
 */
export function BacklinksSection({ pageId }: { pageId: string }) {
  const backlinks = useQuery({ queryKey: ["backlinks", pageId], queryFn: () => api.listBacklinks(pageId) });
  const rows = backlinks.data?.pages;
  // 読み込み中も出さない（リンク元が無いページで、欄が一瞬出て消えないように）
  if (rows ? rows.length === 0 : !backlinks.isError) return null;

  return (
    <Box component="section" aria-labelledby="backlinks-heading" sx={{ mt: 4, pt: 2, borderTop: 1, borderColor: "divider" }}>
      <Typography id="backlinks-heading" component="h2" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
        このページにリンクしているページ
      </Typography>
      <DataList
        label="このページにリンクしているページ"
        columns={columns}
        rows={rows}
        rowKey={(p) => p.id}
        rowLink={(p) => pageLink(p.id)}
        error={backlinks.error}
        empty=""
      />
    </Box>
  );
}
