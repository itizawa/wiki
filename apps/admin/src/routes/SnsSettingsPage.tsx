import { Check, CircleCheck, TriangleAlert } from "lucide-react";
import Alert, { type AlertProps } from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BLUESKY_POST_MAX_GRAPHEMES,
  blueskyConnectInput,
  blueskyPostLength,
  blueskyProfileUrl,
  X_POST_MAX_WEIGHT,
  xPostWeight,
  xProfileUrl,
  type SnsAccount,
  type SnsConnectResult,
  type SnsPostResult,
  type SnsStatus,
  type XConnectResult,
} from "@wiki/shared";
import { useEffect, useState, type FormEvent } from "react";
import { confirmDialog } from "../components/ConfirmDialog";
import { HelpTip } from "../components/HelpTip";
import { Field, Mono, Muted, Row, Section, SkeletonSection } from "../components/ui";
import { api, ApiError, errorMessage } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useWiki } from "../lib/wiki";
import { ExternalSite } from "./SettingsPage";

const textSx = { maxWidth: 680 } as const;

/** サーバーの設定の案内（オーナーが読む「i」の中身）。環境変数の名前は、画面の本文ではなくここにだけ置く。 */
const X_SERVER_SETUP =
  "サーバーを運用するオーナー向け：X の開発者アプリの Client ID・Client Secret と、トークンを保管するための鍵を、API のシークレットに登録します（X_CLIENT_ID・X_CLIENT_SECRET・SNS_TOKEN_KEY）。手順は、リポジトリの docs/operations.md の「SNS 連携」にあります。";

const BLUESKY_SERVER_SETUP =
  "サーバーを運用するオーナー向け：Bluesky の OAuth のクライアントの秘密鍵と、トークンを保管するための鍵を、API のシークレットに登録します（BLUESKY_CLIENT_KEY・SNS_TOKEN_KEY）。手順は、リポジトリの docs/operations.md の「SNS 連携」にあります。";

/** 連携できない（サーバーの設定が足りない）ときの案内。本文は読む人の言葉にして、くわしい手順は「i」に置く。 */
function ServerSetupAlert({ children, setup = X_SERVER_SETUP }: { children: string; setup?: string }) {
  return (
    <Alert severity="info" sx={textSx}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, flexWrap: "wrap" }}>
        {children}
        <HelpTip about="サーバーの設定">{setup}</HelpTip>
      </Box>
    </Alert>
  );
}

/** X の認可の画面から戻ってきたときに出す文。 */
export function xConnectResultMessage(result: XConnectResult, account: SnsAccount | null): { severity: AlertProps["severity"]; text: string } {
  switch (result) {
    case "connected":
      return { severity: "success", text: account ? `X のアカウント（@${account.username}）と連携しました。` : "X のアカウントと連携しました。" };
    case "denied":
      return { severity: "info", text: "X の画面で許可されなかったため、連携していません。" };
    case "expired":
      return { severity: "error", text: "連携の手続きが時間切れになりました（10分まで）。もう一度「X と連携する」を押してください。" };
    case "forbidden":
      return { severity: "error", text: "連携できませんでした。X の画面にいる間に、ログインが切れたか、この wiki の管理者でなくなりました。ログインし直して、もう一度お試しください。" };
    case "failed":
      return {
        severity: "error",
        text: "X から連携の許可を受け取れませんでした。もう一度「X と連携する」を押してください。続くときは、X の開発者アプリの設定（コールバック URL と Client Secret）を確かめてください。",
      };
  }
}

/** Bluesky の認可の画面から戻ってきたときに出す文。 */
export function blueskyConnectResultMessage(result: SnsConnectResult, account: SnsAccount | null): { severity: AlertProps["severity"]; text: string } {
  switch (result) {
    case "connected":
      return { severity: "success", text: account ? `Bluesky のアカウント（@${account.username}）と連携しました。` : "Bluesky のアカウントと連携しました。" };
    case "denied":
      return { severity: "info", text: "Bluesky の画面で許可されなかったため、連携していません。" };
    case "expired":
      return { severity: "error", text: "連携の手続きが時間切れになりました（10分まで）。もう一度「Bluesky と連携する」を押してください。" };
    case "forbidden":
      return {
        severity: "error",
        text: "連携できませんでした。Bluesky の画面にいる間に、ログインが切れたか、この wiki の管理者でなくなりました。ログインし直して、もう一度お試しください。",
      };
    case "failed":
      return { severity: "error", text: "Bluesky から連携の許可を受け取れませんでした。もう一度「Bluesky と連携する」を押してください。" };
  }
}

/** Bluesky と連携するときに入れるハンドルの確かめ。何が違うかと、直し方を返す。 */
export function handleProblem(handle: string): string | null {
  if (handle.trim() === "") return "つなぐアカウントのハンドルを入れてください。";
  if (!blueskyConnectInput.safeParse({ handle }).success) return "ハンドルの形になっていません。example.bsky.social のように、Bluesky のプロフィールに出ているハンドルを入れてください。";
  return null;
}

/** Bluesky のテスト投稿の文面の確かめ。 */
export function blueskyPostTextProblem(text: string): string | null {
  if (text.trim() === "") return "ポストする文面を入れてください。";
  const over = blueskyPostLength(text.trim()) - BLUESKY_POST_MAX_GRAPHEMES;
  if (over > 0) return `長すぎます。${over} 文字ぶん減らしてください。`;
  return null;
}

/** Bluesky のテスト投稿の文面の初めの値。 */
export function defaultBlueskyTestPostText(wikiName: string, now = new Date()): string {
  return `「${wikiName}」と Bluesky の連携のテストです（${formatDateTime(now.toISOString())}）。`;
}

/** テスト投稿の文面の確かめ。何が違うかと、直し方を返す。 */
export function postTextProblem(text: string): string | null {
  if (text.trim() === "") return "ポストする文面を入れてください。";
  const over = xPostWeight(text.trim()) - X_POST_MAX_WEIGHT;
  if (over > 0) return `長すぎます。全角で ${Math.ceil(over / 2)} 文字ぶん（半角なら ${over} 文字ぶん）減らしてください。`;
  return null;
}

/** テスト投稿の文面の初めの値。同じ文面を続けてポストすると X に断られるので、日時を入れる。 */
export function defaultTestPostText(wikiName: string, now = new Date()): string {
  return `「${wikiName}」と X の連携のテストです（${formatDateTime(now.toISOString())}）。`;
}

/**
 * 「設定」の「SNS」タブ（`/w/{key}/settings/sns`）：wiki ごとの SNS 連携（X・Bluesky。SNS ごとの区画を縦に並べる）。wiki の管理者だけ。
 * `result`・`blueskyResult`：X・Bluesky の認可の画面から戻ってきたときの結果（URL の `?x=`・`?bluesky=`）。読んだら `onResultRead` で URL から外す。
 */
export function SnsSettingsPage({ result, blueskyResult, onResultRead }: { result?: XConnectResult; blueskyResult?: SnsConnectResult; onResultRead: () => void }) {
  const { wiki, role } = useWiki();
  const status = useQuery({ queryKey: ["sns"], queryFn: api.snsStatus, enabled: role === "admin" });
  // 再読み込みで同じ結果を出し直さないよう、結果は URL から外して、この画面で持つ
  const [shown, setShown] = useState<XConnectResult | null>(result ?? null);
  const [blueskyShown, setBlueskyShown] = useState<SnsConnectResult | null>(blueskyResult ?? null);
  useEffect(() => {
    if (!result && !blueskyResult) return;
    if (result) setShown(result);
    if (blueskyResult) setBlueskyShown(blueskyResult);
    onResultRead();
  }, [result, blueskyResult, onResultRead]);

  return (
    <Stack spacing={1.5}>
      <Section>
        <Typography variant="h6" component="h2">
          SNS
        </Typography>
        <Muted sx={textSx}>
          「{wiki.name}」の SNS アカウントをつなぎます。つないだアカウントには、この管理画面からポストできます。wiki ごとに、別のアカウントをつなげます。
        </Muted>
      </Section>
      {role !== "admin" ? (
        <Alert severity="info">SNS の連携は、この wiki の管理者だけが行えます。</Alert>
      ) : status.error ? (
        <Alert severity="error">{errorMessage(status.error)}</Alert>
      ) : !status.data ? (
        <SkeletonSection lines={3} />
      ) : (
        <>
          <XSection x={status.data.x} result={shown} onResultClose={() => setShown(null)} />
          <BlueskySection bluesky={status.data.bluesky} result={blueskyShown} onResultClose={() => setBlueskyShown(null)} />
        </>
      )}
    </Stack>
  );
}

function XSection({ x, result, onResultClose }: { x: SnsStatus["x"]; result: XConnectResult | null; onResultClose: () => void }) {
  const connect = useMutation({
    mutationFn: api.connectX,
    // X の認可の画面へ移る。戻ってくるまで、ボタンは押せないままにする
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const connecting = connect.isPending || connect.isSuccess;
  const message = result && xConnectResultMessage(result, x.account);
  const startConnect = () => {
    onResultClose();
    connect.mutate();
  };

  return (
    <Section>
      <Row sx={{ mb: 0.5 }}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          X
        </Typography>
        <ConnectedMark connected={x.account !== null} />
      </Row>

      {message && (
        <Alert severity={message.severity} onClose={onResultClose} sx={{ ...textSx, my: 1 }}>
          {message.text}
        </Alert>
      )}

      {x.account ? (
        <Connected ui={X_UI} account={x.account} available={x.available} connecting={connecting} onReconnect={startConnect} />
      ) : !x.available ? (
        <ServerSetupAlert>まだ X とつないでいません。つなぐにはサーバーの設定が要るので、この wiki のオーナーに頼んでください。</ServerSetupAlert>
      ) : (
        <Stack spacing={1.5} sx={{ alignItems: "flex-start" }}>
          <Muted sx={textSx}>
            「X と連携する」を押すと、X の画面に移ります。つなぎたいアカウントでログインしていることを確かめてから、許可してください。許可すると、この wiki
            は、そのアカウントでのポストと、アカウント名の確認ができるようになります。パスワードは、この管理画面には渡りません。
          </Muted>
          <Button variant="contained" disabled={connecting} onClick={startConnect}>
            {connecting ? "X の画面に移っています…" : "X と連携する"}
          </Button>
        </Stack>
      )}
      {connect.error && (
        <Alert severity="error" sx={{ ...textSx, mt: 1.5 }}>
          {errorMessage(connect.error)}
        </Alert>
      )}
    </Section>
  );
}

/** 連携したあとの区画（アカウント・テスト投稿・解除）で、SNS ごとに違うところ。 */
type ProviderUi = {
  label: string;
  profileUrl: (username: string) => string;
  disconnect: () => Promise<SnsStatus>;
  testPost: (text: string) => Promise<SnsPostResult>;
  /** サーバーの設定の案内（「i」の中身） */
  setup: string;
  defaultText: (wikiName: string) => string;
  /** 文面の長さ（SNS の数え方）と上限 */
  measure: (text: string) => number;
  max: number;
  problem: (text: string) => string | null;
  /** 文字数の下に添える、数え方の説明 */
  countHint: string;
  /** 1ポストの上限の説明 */
  limitText: string;
  /** 連携し直しが要るときのエラーのコード */
  reauthCode: string;
};

const X_UI: ProviderUi = {
  label: "X",
  profileUrl: xProfileUrl,
  disconnect: () => api.disconnectX(),
  testPost: (text) => api.testPostX(text),
  setup: X_SERVER_SETUP,
  defaultText: (name) => defaultTestPostText(name),
  measure: xPostWeight,
  max: X_POST_MAX_WEIGHT,
  problem: postTextProblem,
  countHint: "半角は1、全角は2と数えます",
  limitText: "1ポストは、全角で140文字（半角なら280文字）までです。",
  reauthCode: "x_reauth_required",
};

const BLUESKY_UI: ProviderUi = {
  label: "Bluesky",
  profileUrl: blueskyProfileUrl,
  disconnect: () => api.disconnectBluesky(),
  testPost: (text) => api.testPostBluesky(text),
  setup: BLUESKY_SERVER_SETUP,
  defaultText: (name) => defaultBlueskyTestPostText(name),
  measure: blueskyPostLength,
  max: BLUESKY_POST_MAX_GRAPHEMES,
  problem: blueskyPostTextProblem,
  countHint: "全角も半角も絵文字も、1文字を1と数えます",
  limitText: "1ポストは300文字までです。",
  reauthCode: "bluesky_reauth_required",
};

function Connected({
  ui,
  account,
  available,
  connecting,
  onReconnect,
}: {
  ui: ProviderUi;
  account: SnsAccount;
  available: boolean;
  connecting: boolean;
  onReconnect: () => void;
}) {
  const qc = useQueryClient();
  const disconnect = useMutation({
    mutationFn: ui.disconnect,
    onSuccess: (after) => qc.setQueryData(["sns"], after),
  });
  const askDisconnect = async () => {
    const ok = await confirmDialog({
      title: `@${account.username} との連携を解除しますか？`,
      body: "この wiki から、このアカウントにポストできなくなります。これまでのポストは消えません。あとから、もう一度連携できます。",
      confirmLabel: "連携を解除する",
      cancelLabel: "連携したままにする",
      danger: true,
    });
    if (ok) disconnect.mutate();
  };

  return (
    <Stack spacing={0}>
      <Box sx={{ mt: 0.5 }}>
        <Muted>連携しているアカウント</Muted>
        <Row>
          <Typography sx={{ fontWeight: 600 }}>{account.displayName}</Typography>
          <ExternalSite href={ui.profileUrl(account.username)}>
            <Mono>@{account.username}</Mono>
          </ExternalSite>
        </Row>
        <Muted sx={{ mt: 0.5 }}>
          {account.connectedBy} さんが {formatDateTime(account.connectedAt)} に連携しました。
        </Muted>
      </Box>

      {available ? (
        <TestPost ui={ui} account={account} connecting={connecting} onReconnect={onReconnect} />
      ) : (
        <Box sx={{ mt: 2 }}>
          <ServerSetupAlert setup={ui.setup}>サーバーの設定が足りないため、いまはポストできません。連携の解除はできます。直すには、この wiki のオーナーに頼んでください。</ServerSetupAlert>
        </Box>
      )}

      {/* 連携の解除は、ほかの操作から離して置く */}
      <Box sx={{ mt: 3, pt: 2, borderTop: 1, borderColor: "divider" }}>
        <Typography component="h4" sx={{ fontWeight: 600, fontSize: "0.9375rem" }}>
          連携の解除
        </Typography>
        <Muted sx={textSx}>解除すると、この wiki からこのアカウントにポストできなくなります。これまでのポストは消えません。</Muted>
        <Stack spacing={1} sx={{ mt: 1.5, alignItems: "flex-start" }}>
          <Button variant="outlined" color="error" disabled={disconnect.isPending} onClick={() => void askDisconnect()}>
            {disconnect.isPending ? "解除しています…" : "連携を解除する"}
          </Button>
          {disconnect.error && (
            <Alert severity="error" sx={textSx}>
              {errorMessage(disconnect.error)}
            </Alert>
          )}
        </Stack>
      </Box>
    </Stack>
  );
}

/** テスト投稿：つないだアカウントに、実際に1件ポストして、連携が働いているかを確かめる。 */
function TestPost({ ui, account, connecting, onReconnect }: { ui: ProviderUi; account: SnsAccount; connecting: boolean; onReconnect: () => void }) {
  const { wiki } = useWiki();
  const [text, setText] = useState(() => ui.defaultText(wiki.name));
  const post = useMutation({ mutationFn: (value: string) => ui.testPost(value) });
  const weight = ui.measure(text.trim());
  // 長すぎることは打っている間も出す。空であることは、押したときに出す
  const [emptyProblem, setEmptyProblem] = useState(false);
  const problem = weight > ui.max || emptyProblem ? ui.problem(text) : null;
  const reauth = post.error instanceof ApiError && post.error.code === ui.reauthCode;

  const submit = async () => {
    if (ui.problem(text)) {
      setEmptyProblem(true);
      return;
    }
    const ok = await confirmDialog({
      title: `@${account.username} にポストしますか？`,
      body: `${ui.label} に実際に投稿され、フォロワーにも見えます。ポストしたあとは、${ui.label} の側で消せます。`,
      confirmLabel: "ポストする",
      cancelLabel: "ポストしない",
    });
    if (ok) post.mutate(text.trim());
  };

  return (
    <Box sx={{ mt: 3, pt: 2, borderTop: 1, borderColor: "divider" }}>
      <Typography component="h4" sx={{ fontWeight: 600, fontSize: "0.9375rem" }}>
        テスト投稿
      </Typography>
      <Muted sx={textSx}>
        下の文面を <Mono>@{account.username}</Mono> に実際にポストして、連携が働いているかを確かめます。フォロワーにも見えます。{ui.limitText}
      </Muted>
      <Field
        label="ポストする文面"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setEmptyProblem(false);
          post.reset();
        }}
        multiline
        minRows={3}
        error={problem !== null}
        helperText={problem ?? `${weight} / ${ui.max}（${ui.countHint}）`}
        slotProps={{ formHelperText: { role: problem ? "alert" : undefined } }}
        sx={{ mt: 2, width: "100%", maxWidth: 680 }}
      />
      {/* 結果は、押したボタンのそばに出す */}
      <Stack spacing={1} sx={{ mt: 1.5, alignItems: "flex-start" }}>
        <Button variant="outlined" disabled={post.isPending || weight > ui.max} onClick={() => void submit()}>
          {post.isPending ? "ポストしています…" : "テスト投稿する"}
        </Button>
        {post.data && !post.isPending && (
          <Alert severity="success" icon={<CircleCheck size={20} />} sx={textSx}>
            ポストしました。連携は働いています。 <ExternalSite href={post.data.url}>ポストを {ui.label} で見る</ExternalSite>
          </Alert>
        )}
        {post.error && (
          <Alert
            severity="error"
            icon={<TriangleAlert size={20} />}
            sx={textSx}
            action={
              reauth ? (
                <Button color="inherit" size="small" disabled={connecting} onClick={onReconnect}>
                  {ui.label} と連携し直す
                </Button>
              ) : undefined
            }
          >
            {errorMessage(post.error)}
          </Alert>
        )}
      </Stack>
    </Box>
  );
}

/** 連携しているかを、色だけでなく印と文字でも示す。 */
function ConnectedMark({ connected }: { connected: boolean }) {
  return (
    <Muted component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, color: connected ? "success.main" : "text.secondary" }}>
      {connected && <Check size={16} />}
      {connected ? "連携中" : "未連携"}
    </Muted>
  );
}

/**
 * Bluesky の区画。未連携なら、つなぐアカウントのハンドルを入れて「Bluesky と連携する」を押すと、そのアカウントの認可の画面に移る。
 * 連携し直すときは、いまのアカウントのハンドルで始める（別のアカウントにするなら、解除してからつなぐ）。
 */
function BlueskySection({ bluesky, result, onResultClose }: { bluesky: SnsStatus["bluesky"]; result: SnsConnectResult | null; onResultClose: () => void }) {
  const [handle, setHandle] = useState("");
  const [handleTouched, setHandleTouched] = useState(false);
  const connect = useMutation({
    mutationFn: (value: string) => api.connectBluesky(value),
    // Bluesky の認可の画面へ移る。戻ってくるまで、ボタンは押せないままにする
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const connecting = connect.isPending || connect.isSuccess;
  const message = result && blueskyConnectResultMessage(result, bluesky.account);
  const problem = handleTouched ? handleProblem(handle) : null;
  const startConnect = (value: string) => {
    onResultClose();
    connect.mutate(value);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setHandleTouched(true);
    if (handleProblem(handle)) return;
    startConnect(handle);
  };

  return (
    <Section>
      <Row sx={{ mb: 0.5 }}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          Bluesky
        </Typography>
        <ConnectedMark connected={bluesky.account !== null} />
      </Row>

      {message && (
        <Alert severity={message.severity} onClose={onResultClose} sx={{ ...textSx, my: 1 }}>
          {message.text}
        </Alert>
      )}

      {bluesky.account ? (
        <Connected
          ui={BLUESKY_UI}
          account={bluesky.account}
          available={bluesky.available}
          connecting={connecting}
          onReconnect={() => startConnect(bluesky.account!.username)}
        />
      ) : !bluesky.available ? (
        <ServerSetupAlert setup={BLUESKY_SERVER_SETUP}>まだ Bluesky とつないでいません。つなぐにはサーバーの設定が要るので、この wiki のオーナーに頼んでください。</ServerSetupAlert>
      ) : (
        <Stack component="form" noValidate onSubmit={submit} spacing={1.5} sx={{ alignItems: "flex-start" }}>
          <Muted sx={textSx}>
            つなぎたいアカウントのハンドルを入れて「Bluesky と連携する」を押すと、そのアカウントの Bluesky の画面に移ります。許可すると、この wiki
            は、そのアカウントでのポストができるようになります。パスワードは、この管理画面には渡りません。
          </Muted>
          <Field
            label="ハンドル"
            placeholder="example.bsky.social"
            value={handle}
            onChange={(e) => {
              setHandle(e.target.value);
              connect.reset();
            }}
            onBlur={() => setHandleTouched(handle.trim() !== "")}
            error={problem !== null}
            helperText={problem ?? "Bluesky のプロフィールに出ている、@ のあとの部分です。"}
            slotProps={{ formHelperText: { role: problem ? "alert" : undefined }, htmlInput: { autoCapitalize: "none", autoCorrect: "off", spellCheck: false } }}
            sx={{ width: "100%", maxWidth: 400 }}
          />
          <Button type="submit" variant="contained" disabled={connecting}>
            {connecting ? "Bluesky の画面に移っています…" : "Bluesky と連携する"}
          </Button>
        </Stack>
      )}
      {connect.error && (
        <Alert severity="error" sx={{ ...textSx, mt: 1.5 }}>
          {errorMessage(connect.error)}
        </Alert>
      )}
    </Section>
  );
}
