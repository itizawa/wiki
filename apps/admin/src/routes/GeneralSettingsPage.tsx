import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import LinearProgress from "@mui/material/LinearProgress";
import MuiLink from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { confirmDialog } from "../components/ConfirmDialog";
import { HelpHeading } from "../components/HelpTip";
import { Mono, Muted, Row, SaveNotice, Section, StatusChip } from "../components/ui";
import { WikiIcon } from "../components/WikiIcon";
import { useWikiIdentityForm } from "../components/WikiIdentityForm";
import { api, errorMessage } from "../lib/api";
import { downloadBlob } from "../lib/export";
import { useRefreshWikis, useWiki } from "../lib/wiki";
import type { ExportProgress, ExportResult } from "../lib/wikiExport";

/**
 * 「設定」の「一般」タブ：wiki の表示名と画像（変えるのはオーナーだけ）と、変えられない key・公開サイトの URL、エクスポート（管理者だけ）。
 * 表示名と画像を変えるのは、この画面だけ（「全体の管理」の wiki の一覧からは、「設定を開く」でここへ来る）。
 */
export function GeneralSettingsPage() {
  const { wiki, isOwner, role } = useWiki();
  return (
    <Stack spacing={1.5}>
      <Section>
        <Typography variant="subtitle1" component="h2" gutterBottom>
          表示名と画像
        </Typography>
        {isOwner ? (
          <IdentityForm key={wiki.key} />
        ) : (
          <>
            <Alert severity="info" sx={{ mb: 1.5 }}>
              表示名と画像の変更は、オーナーだけが行えます。
            </Alert>
            <Box>
              <Muted>表示名</Muted>
              <Typography>{wiki.name}</Typography>
            </Box>
            <Box sx={{ mt: 1 }}>
              <Muted>画像</Muted>
              <Row sx={{ mt: 0.5 }}>
                <WikiIcon wiki={wiki} size={40} />
                {!wiki.iconUrl && <Typography>未設定（表示名の頭文字を出しています）</Typography>}
              </Row>
            </Box>
          </>
        )}
      </Section>
      <SitePublicSection />
      <Section>
        <HelpHeading variant="subtitle1" component="h2" help="key は作成後に変えられません（公開サイトの URL がすべて変わるため）。" sx={{ mb: 0.5 }}>
          key と公開サイト
        </HelpHeading>
        <Box>
          <Muted>key</Muted>
          <Mono sx={{ display: "block" }}>{wiki.key}</Mono>
        </Box>
        <Box sx={{ mt: 1 }}>
          <Muted>公開サイトの URL</Muted>
          <MuiLink href={wiki.origin} target="_blank" rel="noreferrer">
            <Mono component="span">{wiki.origin}</Mono>
          </MuiLink>
          {!wiki.sitePublic && <Muted component="span"> （いまは非公開で、だれも見られません）</Muted>}
        </Box>
      </Section>
      {role === "admin" && <ExportSection key={wiki.key} />}
    </Stack>
  );
}

function IdentityForm() {
  const { wiki } = useWiki();
  const [done, setDone] = useState<string | null>(null);
  const form = useWikiIdentityForm(wiki, {
    onSaved: (before, after) =>
      setDone(before.name !== after.name ? "保存しました。表示名は、公開サイトに次のビルドで反映されます。" : "画像を保存しました。"),
  });
  return (
    <Box
      component="form"
      sx={{ maxWidth: 680 }}
      onSubmit={(e) => {
        e.preventDefault();
        setDone(null);
        form.submit();
      }}
    >
      {form.fields}
      {done && !form.changed && (
        <SaveNotice onClose={() => setDone(null)} sx={{ mt: 2, mb: 0 }}>
          {done}
        </SaveNotice>
      )}
      <Row sx={{ mt: 2 }}>
        <Button type="submit" variant="contained" size="medium" disabled={!form.canSave}>
          保存する
        </Button>
        {form.changed && (
          <Button size="medium" disabled={form.saving} onClick={form.reset}>
            変更を取り消す
          </Button>
        )}
      </Row>
    </Box>
  );
}

/**
 * 公開サイトの公開・非公開（変えるのはオーナーだけ）。非公開の間は、ページの公開範囲を変えないまま、サイトをだれも見られない。
 * 非公開にするときだけ確認を出す（公開に戻すのは、すぐ戻せるので確認しない）。
 */
function SitePublicSection() {
  const { wiki, isOwner } = useWiki();
  const refreshWikis = useRefreshWikis();
  const [done, setDone] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (sitePublic: boolean) => api.updateSettings({ sitePublic }),
    onSuccess: async (_, sitePublic) => {
      await refreshWikis();
      setDone(
        sitePublic
          ? "公開サイトを公開にしました。サイトへの反映は数分後（ビルド後）です。"
          : "公開サイトを非公開にしました。サイトからの取り下げは数分後（ビルド後）です。",
      );
    },
  });

  const change = async (sitePublic: boolean) => {
    setDone(null);
    if (!sitePublic) {
      const ok = await confirmDialog({
        title: `「${wiki.name}」の公開サイトを非公開にしますか？`,
        body: "公開サイトは、だれも見られなくなります。各ページの公開範囲は変わらず、公開に戻せば元のとおりに出ます。サイトに反映されるまで、数分かかります。",
        confirmLabel: "公開サイトを非公開にする",
        cancelLabel: "公開のままにする",
        danger: true,
      });
      if (!ok) return;
    }
    save.mutate(sitePublic);
  };

  return (
    <Section>
      <HelpHeading
        variant="subtitle1"
        component="h2"
        help="非公開の間は、だれも公開サイトを見られません（トップ、各ページ、限定公開の URL、RSS、サイトマップ、検索）。各ページの公開範囲は変わらないので、公開に戻せば元のとおりに出ます。管理画面での編集・公開・予約と、予約の実行は、今までどおり使えます。アーカイブと違い、管理画面の一覧からは外れません。サイトへの反映は数分後（ビルド後）です。"
        sx={{ mb: 0.5 }}
      >
        公開サイトの公開・非公開
      </HelpHeading>
      <Row sx={{ mb: 1 }}>
        <Muted>いまの状態</Muted>
        {wiki.sitePublic ? <StatusChip status="public" label="公開中" /> : <StatusChip label="非公開" />}
      </Row>
      {save.error && (
        <Alert severity="error" sx={{ mb: 1.5 }}>
          {errorMessage(save.error)}
        </Alert>
      )}
      {done && <SaveNotice onClose={() => setDone(null)}>{done}</SaveNotice>}
      {isOwner ? (
        <Button
          variant={wiki.sitePublic ? "outlined" : "contained"}
          color={wiki.sitePublic ? "error" : "primary"}
          size="medium"
          disabled={save.isPending}
          onClick={() => void change(!wiki.sitePublic)}
        >
          {wiki.sitePublic ? "公開サイトを非公開にする" : "公開サイトを公開する"}
        </Button>
      ) : (
        <Alert severity="info">公開サイトの公開・非公開の切り替えは、オーナーだけが行えます。</Alert>
      )}
    </Section>
  );
}

const EXPORT_STEP_LABELS: Record<ExportProgress["step"], string> = { pages: "ページを取得しています", images: "画像を取得しています" };

/** wiki 全体を Markdown と画像の ZIP でダウンロードする（管理者だけ）。ZIP はブラウザで組み立てるので、この画面を離れると止まる。 */
function ExportSection() {
  const { wiki } = useWiki();
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const abort = useRef<AbortController | null>(null);
  // 別の画面へ移ったら、裏で取り続けない
  useEffect(() => () => abort.current?.abort(), []);

  const run = useMutation({
    /** やめたときは null */
    mutationFn: async (): Promise<Omit<ExportResult, "zip"> | null> => {
      const controller = new AbortController();
      abort.current = controller;
      setProgress(null);
      try {
        // ZIP のライブラリごと、押したときに読む（最初に読む JS に入れない）
        const { exportWiki } = await import("../lib/wikiExport").catch((cause: unknown) => {
          throw new Error("書き出しに使うファイルを読み込めませんでした。通信を確かめ、画面を読み込み直してから、もう一度お試しください。", { cause });
        });
        controller.signal.throwIfAborted();
        const { zip, ...result } = await exportWiki({
          siteOrigin: wiki.origin,
          signal: controller.signal,
          loadPages: (cursor, signal) => api.exportPages(wiki.key, cursor, signal),
          onProgress: setProgress,
        });
        controller.signal.throwIfAborted();
        downloadBlob(zip, `${wiki.key}-${new Date().toLocaleDateString("sv-SE")}.zip`);
        return result;
      } catch (err) {
        if (controller.signal.aborted) return null;
        throw err;
      }
    },
  });
  const result = run.data;

  return (
    <Section>
      <HelpHeading
        variant="subtitle1"
        component="h2"
        help="ゴミ箱のページ・過去の版・版になっていない下書き・テンプレート・音声・wiki の設定は入りません。書き出したことは、監査ログに残ります。"
        sx={{ mb: 0.5 }}
      >
        エクスポート
      </HelpHeading>
      <Muted sx={{ mb: 1.5 }}>すべてのページ（非公開のページも）を Markdown にして、使っている画像といっしょに ZIP でダウンロードします。</Muted>
      {run.error && (
        <Alert severity="error" sx={{ mb: 1.5 }}>
          エクスポートを中止しました。ZIP はダウンロードしていません。理由：{errorMessage(run.error)}
        </Alert>
      )}
      {result === null && (
        <Alert severity="info" role="status" onClose={() => run.reset()} sx={{ mb: 1.5 }}>
          エクスポートをやめました。ZIP はダウンロードしていません。
        </Alert>
      )}
      {result && (
        <SaveNotice onClose={() => run.reset()} sx={{ mb: 1.5 }}>
          {`ZIP をダウンロードしました（ページ ${result.pages} 件、画像 ${result.images} 枚）。`}
        </SaveNotice>
      )}
      {result && result.missingImages.length > 0 && (
        <Alert severity="warning" sx={{ mb: 1.5, "& .MuiAlert-message": { minWidth: 0 } }}>
          {`取れなかった画像が ${result.missingImages.length} 枚あり、ZIP に入っていません。使っているページは、ZIP の中の「取れなかった画像.txt」で確かめられます。`}
          <Box component="ul" sx={{ m: 0, mt: 1, pl: 2.5, maxHeight: 200, overflow: "auto" }}>
            {result.missingImages.map((name) => (
              <li key={name}>
                <Mono sx={{ overflowWrap: "anywhere" }}>{name}</Mono>
              </li>
            ))}
          </Box>
        </Alert>
      )}
      {run.isPending && (
        <Box sx={{ mb: 1.5, maxWidth: 480 }}>
          <Typography variant="body2" sx={{ mb: 0.5, fontVariantNumeric: "tabular-nums" }}>
            {progress ? `${EXPORT_STEP_LABELS[progress.step]}（${progress.done} / ${progress.total} ${progress.step === "pages" ? "件" : "枚"}）` : "準備しています"}
          </Typography>
          <LinearProgress
            aria-label="エクスポートの進みぐあい"
            {...(progress && progress.total > 0 ? { variant: "determinate" as const, value: (progress.done / progress.total) * 100 } : {})}
          />
          <Muted sx={{ mt: 0.5 }}>終わるまで、この画面を開いたままにしてください。</Muted>
        </Box>
      )}
      <Row>
        <Button variant="contained" size="medium" disabled={run.isPending} onClick={() => run.mutate()}>
          ZIP をダウンロード
        </Button>
        {run.isPending && (
          <Button size="medium" onClick={() => abort.current?.abort()}>
            やめる
          </Button>
        )}
      </Row>
    </Section>
  );
}
