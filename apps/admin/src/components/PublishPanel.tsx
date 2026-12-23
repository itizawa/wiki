import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import { confirmDialog } from "./ConfirmDialog";
import { HelpTip } from "./HelpTip";
import { Tooltip } from "./Tooltip";
import Typography from "@mui/material/Typography";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  isoToJstLocal,
  isWithinParent,
  jstLocalToIso,
  type PageDetail,
  type PublishVisibility,
  type ScheduledAction,
} from "@wiki/shared";
import { useMemo, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useScheduleToasts } from "../lib/scheduleActions";
import { useRefreshWikis, useWiki } from "../lib/wiki";
import { focusAfterRemoval } from "../lib/focus";
import { formatDateTime } from "../lib/format";
import { checkRunAt } from "../lib/runAt";
import { publicPageUrl } from "../lib/publicUrl";
import { scheduleChoices, type ScheduleKind } from "../lib/scheduleKind";
import { checkLinkImpact, linkImpactText, NO_LINK_IMPACT } from "../lib/linkImpact";
import { descendantImpact, pageHierarchy } from "../lib/visibility";
import { visibilityLabel } from "../routes/PagesPage";
import { Field, Mono, Muted, Row, StatusChip } from "./ui";

const statusLabel: Record<ScheduledAction["status"], string> = {
  scheduled: "予約中",
  running: "実行中",
  done: "実行済み",
  failed: "失敗",
  canceled: "取り消し済み",
};

export const actionLabel = (a: Pick<ScheduledAction, "actionType" | "targetVisibility">) =>
  a.actionType === "publish_page"
    ? a.targetVisibility === "unlisted"
      ? "限定公開"
      : "公開"
    : a.actionType === "unpublish_page"
      ? "非公開化"
      : "マージ";

type PanelTab = "publish" | "schedule";
const tabId = (tab: PanelTab) => `publish-tab-${tab}`;
const tabPanelId = (tab: PanelTab) => `publish-tabpanel-${tab}`;

/**
 * まだ版になっていない変更があれば、いまの内容を版にしてから、その版を持つページを返す（無ければ、いまのページをそのまま返す）。
 * 版を作れなかったら例外を投げる（公開・予約は行わない）。
 */
export type EnsureVersion = () => Promise<PageDetail>;

/**
 * 公開の設定：公開/非公開化、限定公開URL、予約。編集画面の「公開」ポップオーバーの中に出す。
 * 「公開」（今すぐ変える）と「予約」（日時を決めて変える）をタブで分ける。入っている予約の数は、タブの名前に添える。
 * 公開と予約は版に対して行う。まだ版になっていない変更（`dirty`）があれば、押したときにいまの内容を版にし、その版を使う。
 */
export function PublishPanel({ page, dirty, ensureVersion }: { page: PageDetail; dirty: boolean; ensureVersion: EnsureVersion }) {
  const qc = useQueryClient();
  const refreshWikis = useRefreshWikis();
  const schedule = useQuery({ queryKey: ["schedule", page.id], queryFn: () => api.listSchedule({ pageId: page.id }) });
  const structure = useQuery({ queryKey: ["structure"], queryFn: api.structure });
  const [picked, setVisibility] = useState<PublishVisibility>(page.visibility === "unlisted" ? "unlisted" : "public");
  const [applyToDescendants, setApplyToDescendants] = useState(false);
  const [runAt, setRunAt] = useState(() => isoToJstLocal(new Date(Date.now() + 24 * 3600_000).toISOString()).slice(0, 11) + "07:00");
  // 予約する操作。選ぶまでは null（選べるものを既定にする）
  const [pickedKind, setPickedKind] = useState<ScheduleKind | null>(null);
  const [tab, setTab] = useState<PanelTab>("publish");

  // 配下のページには、親と同じか、より狭い公開範囲しか設定できない
  const { parent, descendants } = useMemo(() => pageHierarchy(structure.data, page.id), [structure.data, page.id]);
  const canPick = (v: PublishVisibility) => isWithinParent(v, parent?.visibility ?? null);
  const parentReason = parent ? `親ページが${visibilityLabel[parent.visibility]}のため` : "";
  /** 確認の前に、切れるリンク元を調べている（そのあいだは、もう一度押せないようにする） */
  const [checking, setChecking] = useState(false);
  const visibility: PublishVisibility = canPick(picked) ? picked : "unlisted";
  const blockedByParent = !canPick("unlisted");
  const impact = descendantImpact(descendants, visibility);
  const publishedDescendants = descendants.filter((d) => d.published).length;
  const blockedByDescendants = impact.wider > 0 && !applyToDescendants;

  const toasts = useScheduleToasts();
  // 予約の日時は、送る前に過去・空を確かめる（編集カレンダーの日時の変更と同じ）
  const runAtCheck = checkRunAt(runAt, Date.now());

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["page", page.id] });
    await qc.invalidateQueries({ queryKey: ["structure"] });
    await qc.invalidateQueries({ queryKey: ["schedule"] });
    await qc.invalidateQueries({ queryKey: ["pages"] });
    // wiki の一覧に出す「公開中のページ」の件数
    void refreshWikis();
  };
  const action = useMutation({ mutationFn: (fn: () => Promise<unknown>) => fn(), onSuccess: refresh });

  const published = page.publishedVersionId !== null && page.visibility !== "private";
  // 公開 URL は wiki ごとのサブドメイン
  const { origin, sitePublic } = useWiki().wiki;
  const url = publicPageUrl(origin, page);
  const pending = (schedule.data?.actions ?? []).filter((a) => a.status === "scheduled" || a.status === "failed" || a.status === "running");
  // 何も変わらない予約（いまの版をすでに公開中のページの公開、非公開のページの非公開化）は選べなくする
  const { kind: scheduleKind, choices: kindChoices } = scheduleChoices(
    {
      published,
      current: page.visibility,
      target: visibility,
      hasNewerVersion: page.publishedVersionId !== page.headVersionId,
      dirty,
      actions: pending,
    },
    pickedKind,
  );

  /** 公開から狭めると、公開サイトで切れるリンク元。公開中のページを狭めないなら、調べずに「無い」とする */
  const linkImpactOf = async (to: "private" | "unlisted", withDescendants: boolean) => {
    const narrowsPublic =
      (published && page.visibility === "public") || (withDescendants && descendants.some((d) => d.published && d.visibility === "public"));
    if (!narrowsPublic) return NO_LINK_IMPACT;
    setChecking(true);
    try {
      return await checkLinkImpact(page.id, { to, descendants: withDescendants });
    } finally {
      setChecking(false);
    }
  };

  // 公開範囲は、今すぐの公開にも、公開の予約にも使う。どちらのタブでも選べるようにする
  const visibilitySelect = (sx: object, label?: string) => (
    <Field
      select
      label={label}
      slotProps={label ? undefined : { htmlInput: { "aria-label": "公開範囲" } }}
      value={visibility}
      disabled={blockedByParent}
      onChange={(e) => setVisibility(e.target.value as PublishVisibility)}
      sx={sx}
    >
      <MenuItem value="public" disabled={!canPick("public")}>
        公開{!canPick("public") && `（${parentReason}選べません）`}
      </MenuItem>
      <MenuItem value="unlisted" disabled={!canPick("unlisted")}>
        限定公開（URLを知る人のみ）{!canPick("unlisted") && `（${parentReason}選べません）`}
      </MenuItem>
    </Field>
  );

  return (
    <Box component="section" aria-label="公開">
      <Tabs value={tab} onChange={(_, next: PanelTab) => setTab(next)} aria-label="公開の設定" sx={{ px: 1, borderBottom: 1, borderColor: "divider" }}>
        <Tab value="publish" label="公開" id={tabId("publish")} aria-controls={tabPanelId("publish")} />
        <Tab
          value="schedule"
          label={pending.length > 0 ? `予約（${pending.length}）` : "予約"}
          id={tabId("schedule")}
          aria-controls={tabPanelId("schedule")}
        />
      </Tabs>
      <Stack spacing={1.5} role="tabpanel" id={tabPanelId(tab)} aria-labelledby={tabId(tab)} sx={{ p: 2 }}>
        {tab === "publish" && (
          <>
            {!sitePublic && (
              <Alert severity="warning">
                この wiki の公開サイトは非公開です。公開しても、サイトを公開に戻すまで、まだだれにも見えません。
              </Alert>
            )}
            <Stack spacing={0.75} sx={{ alignItems: "flex-start" }}>
              {!published && <StatusChip label="非公開" />}
              {published && page.visibility === "public" && <StatusChip status="public" label="公開中" />}
              {published && page.visibility === "unlisted" && <StatusChip status="unlisted" label="限定公開中" />}
              {published && page.publishedVersionId !== page.headVersionId && (
                <Muted>
                  {page.autoPublish
                    ? "公開版より新しい編集があります。次の自動の公開（5分おき）で反映されます（公開の許可がない外部アプリの編集は、手で公開するまで反映されません）。"
                    : "公開版より新しい編集があります。反映するにはもう一度公開してください。"}
                </Muted>
              )}
              {published && url && (
                <Typography variant="body2" sx={{ wordBreak: "break-all" }}>
                  <Link href={url} target="_blank" rel="noreferrer">
                    <Mono>{url}</Mono>
                  </Link>
                </Typography>
              )}
              {published && page.visibility === "unlisted" && (
                <Alert severity="warning">このページはURLを知る人が閲覧できます。機密情報は載せないでください。</Alert>
              )}
              {published && <Muted>サイトへの反映は数分後（ビルド後）です。</Muted>}
            </Stack>

            {blockedByParent && parent && (
              <Alert severity="info">
                親ページ「{parent.title}」が非公開のため、このページは公開できません。先に親ページを公開してください。
              </Alert>
            )}
            <Row>
              {visibilitySelect({ flex: 1, minWidth: 0 })}
              {/* 無効なボタンはホバーを受けないので、理由は外側の span に出す */}
              <Tooltip title={blockedByParent ? `${parentReason}公開できません` : ""}>
                <span>
                  <Button
                    variant="contained"
                    size="medium"
                    disabled={action.isPending || checking || blockedByParent || blockedByDescendants}
                    onClick={async () => {
                      const links = visibility === "unlisted" ? linkImpactText(await linkImpactOf("unlisted", applyToDescendants)) : "";
                      if (applyToDescendants && impact.changed > 0) {
                        const ok = await confirmDialog({
                          title: "配下のページもまとめて変えますか？",
                          body: `このページと、配下の公開中のページ ${impact.changed} 件を「${visibilityLabel[visibility]}」にします。まだ公開していない配下のページは非公開のままです。あとから、それぞれのページで個別に変えられます。${links}`,
                          confirmLabel: `${impact.changed + 1} 件を${visibilityLabel[visibility]}にする`,
                          cancelLabel: "やめる",
                        });
                        if (!ok) return;
                      } else if (links) {
                        // 公開から限定公開へ狭めると切れるリンクがある（か、確かめられなかった）ときだけ、確かめる
                        const ok = await confirmDialog({
                          title: "このページを限定公開にしますか？",
                          body: `URLを知る人だけが見られるページになります（反映は数分後、ビルドのあとです）。${links}`,
                          confirmLabel: "限定公開にする",
                          cancelLabel: "公開したままにする",
                        });
                        if (!ok) return;
                      }
                      action.mutate(async () => api.publish(page.id, { versionId: (await ensureVersion()).headVersionId, visibility, applyToDescendants }));
                    }}
                  >
                    {published ? (dirty ? "いまの内容で公開し直す" : "最新版で公開し直す") : "今すぐ公開"}
                  </Button>
                </span>
              </Tooltip>
            </Row>
            {dirty && !blockedByParent && <Muted>いまの内容を版として残し、その版を公開します。</Muted>}
            {publishedDescendants > 0 && !blockedByParent && (
              <FormControlLabel
                control={<Checkbox size="small" checked={applyToDescendants} onChange={(e) => setApplyToDescendants(e.target.checked)} />}
                label={
                  <Typography variant="body2">
                    配下のすべてのページも同じ公開範囲にする
                    {impact.changed > 0 && `（${impact.changed} 件が変わります）`}
                  </Typography>
                }
              />
            )}
            {blockedByDescendants && (
              <Typography variant="body2" color="warning.main">
                配下に「{visibilityLabel[visibility]}」より広い公開範囲のページが {impact.wider} 件あるため、このままでは変えられません。「配下のすべてのページも同じ公開範囲にする」を選んでください。
              </Typography>
            )}
            {published && (
              <Stack spacing={0.5}>
                <Row sx={{ gap: 0 }}>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={page.autoPublish}
                        disabled={action.isPending}
                        onChange={(e) => {
                          // 制御された入力は、このあと元の値に戻るので、いまの値を先に取っておく
                          const enabled = e.target.checked;
                          action.mutate(() => api.setAutoPublish(page.id, enabled));
                        }}
                      />
                    }
                    label="新しい編集を自動で公開する"
                    sx={{ mr: 0 }}
                  />
                  <HelpTip about="自動で公開">
                    オンにすると、このページに新しい版ができるたび、5分おきの自動の処理が最新版で公開し直します。公開範囲は変わりません。非公開のあいだは何もしません。公開の許可がない外部アプリの編集は自動では公開しないので、内容を確かめて手で公開してください。
                  </HelpTip>
                </Row>
                {page.autoPublish && (
                  <Muted>
                    編集が版になったあと、5分おきの処理で公開側に反映されます（サイトへの反映はさらにビルドのあと）。
                    {page.publishedVersionId !== page.headVersionId && "いまある新しい編集も、次の処理で公開されます（公開の許可がない外部アプリの編集を除く）。"}
                  </Muted>
                )}
              </Stack>
            )}
            {published && (
              <Row>
                <Button
                  variant="outlined"
                  disabled={action.isPending || checking}
                  onClick={async () => {
                    const links = linkImpactText(await linkImpactOf("private", publishedDescendants > 0));
                    // 配下に公開中のページがあれば、まとめて非公開にする（配下は親より広くできないため）
                    const ok = await confirmDialog({
                      title: publishedDescendants > 0 ? "このページと配下のページを非公開にしますか？" : "このページを非公開にしますか？",
                      body:
                        (publishedDescendants > 0 ? `配下の公開中のページ ${publishedDescendants} 件も、まとめて非公開になります。` : "") +
                        "公開サイトから見られなくなります（反映は数分後、ビルドのあとです）。あとでもう一度公開できます。" +
                        links,
                      confirmLabel: publishedDescendants > 0 ? `${publishedDescendants + 1} 件を非公開にする` : "非公開にする",
                      cancelLabel: "公開したままにする",
                    });
                    if (ok) action.mutate(() => api.unpublish(page.id, publishedDescendants > 0 ? { applyToDescendants: true } : undefined));
                  }}
                >
                  非公開にする…
                </Button>
                {page.visibility === "unlisted" && (
                  <Button
                    variant="outlined"
                    disabled={action.isPending}
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: "限定公開URLを再発行しますか？",
                        body: "いまのURLは、次のビルドのあと見られなくなります。すでに伝えた相手には、新しいURLを伝え直す必要があります。",
                        confirmLabel: "URLを再発行する",
                        cancelLabel: "いまのURLのままにする",
                        danger: true,
                      });
                      if (ok) action.mutate(() => api.rotateUnlistedKey(page.id));
                    }}
                  >
                    URLを再発行…
                  </Button>
                )}
              </Row>
            )}

          </>
        )}
        {tab === "schedule" && (
          <>
            <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
              <Field select fullWidth slotProps={{ htmlInput: { "aria-label": "予約する操作" } }} value={scheduleKind} onChange={(e) => setPickedKind(e.target.value as ScheduleKind)}>
                {kindChoices.map((c) => (
                  <MenuItem key={c.value} value={c.value} disabled={c.disabled}>
                    {c.label}
                  </MenuItem>
                ))}
              </Field>
              {scheduleKind === "publish_page" && visibilitySelect({ width: "100%" }, "公開範囲")}
              <Field
                type="datetime-local"
                label="日時（JST）"
                fullWidth
                value={runAt}
                onChange={(e) => {
                  setRunAt(e.target.value);
                  // 日時を直したら、前に送って返ったエラーは古いので消す
                  action.reset();
                }}
                error={runAtCheck.error !== null}
                helperText={runAtCheck.error ?? "いまより先の日時を選べます。"}
                slotProps={{ htmlInput: { min: runAtCheck.min } }}
              />
              <Button
                variant="outlined"
                disabled={action.isPending || runAtCheck.error !== null}
                onClick={() =>
                  action.mutate(async () => {
                    const created = await api.createSchedule(
                      scheduleKind === "publish_page"
                        ? {
                            actionType: "publish_page",
                            pageId: page.id,
                            versionId: (await ensureVersion()).headVersionId,
                            targetVisibility: visibility,
                            runAt: jstLocalToIso(runAt),
                          }
                        : { actionType: "unpublish_page", pageId: page.id, runAt: jstLocalToIso(runAt) },
                    );
                    toasts.created(created, page.title);
                  })
                }
              >
                予約する
              </Button>
              <Muted>
                {scheduleKind === "publish_page" &&
                  `${dirty ? "いまの内容を版として残し、その版を予約します。" : "予約時点の版が公開されます。"}予約後の編集は含まれません。`}
                反映は予約時刻から数分以内です。
              </Muted>
            </Stack>
            {pending.length > 0 && (
              <Stack component="ul" spacing={1} sx={{ listStyle: "none", p: 0, m: 0 }}>
                {pending.map((a) => (
                  <Stack component="li" key={a.id} spacing={0.5}>
                    <Row>
                      <StatusChip status={a.status} label={statusLabel[a.status]} />
                      <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                        {formatDateTime(a.runAt)} に{actionLabel(a)}
                      </Typography>
                      {(a.status === "scheduled" || a.status === "failed") && (
                        <Button
                          variant="text"
                          color="error"
                          onClick={(e) => {
                            // 押したボタンは行ごと消えるので、次の予約（無ければ「予約」のタブ）にフォーカスを移す
                            const restore = focusAfterRemoval(e.currentTarget.closest("li"), {
                              scope: e.currentTarget.closest("ul"),
                              focusSelector: "li button",
                              fallback: () => document.getElementById(tabId("schedule")),
                            });
                            action.mutate(() => toasts.cancel({ ...a, pageTitle: a.pageTitle ?? page.title }), { onSuccess: restore });
                          }}
                        >
                          予約を取り消す
                        </Button>
                      )}
                    </Row>
                    {a.editedAfterSchedule && (
                      <Typography variant="body2" color="warning.main">
                        予約後に編集があります（予約内容には反映されません。反映するなら予約し直してください）
                      </Typography>
                    )}
                    {a.lastError && (
                      <Typography variant="body2" color="error">
                        {a.lastError}（{a.attempts}回試行）
                      </Typography>
                    )}
                  </Stack>
                ))}
              </Stack>
            )}
          </>
        )}
        {action.error && <Alert severity="error">{errorMessage(action.error)}</Alert>}
      </Stack>
    </Box>
  );
}
