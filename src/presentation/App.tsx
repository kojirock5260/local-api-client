import { useEffect, useRef, useState } from "preact/hooks";
import { load, save } from "../application/storage";
import { type ApiState, emptyApi, normalizeApi } from "../domain/apiState";
import {
  fromStoredResponse,
  type HistoryEntry,
  pushHistory,
  type StoredResponse,
} from "../domain/history";
import {
  type Draft,
  emptyDraft,
  type HeaderRow,
  newHeader,
  normalizeDraft,
} from "../domain/request";
import type { ResponseData } from "../domain/response";
import {
  duplicateSaved,
  evictedBy,
  type SavedRequest,
  savedKey,
  upsertSaved,
} from "../domain/saved";
import { mergeSaved, parseSavedFile } from "../domain/savedFile";
import { setVariable, toLookup } from "../domain/variables";
import ApiView from "./ApiView";
import HistoryView from "./HistoryView";
import RequestView from "./RequestView";
import SavedView from "./SavedView";
import Toasts, { type ToastItem, type ToastKind } from "./Toast";
import VarsDialog from "./VarsDialog";

/** 上部のタブで切り替わる画面。 */
type View = "request" | "history" | "saved" | "api";

/**
 * 画面全体の入れ物。
 *
 * Draft・履歴・保存リクエストの状態と、ストレージへの読み書きをここに集めて、
 * 表示は各ビューに任せる。ビュー側が直接ストレージを触らないようにしているのは、
 * 保存のタイミングを 1 か所で把握できるようにするため。
 *
 * @returns ヘッダー・タブ・選択中のビュー・トースト・フッターを積んだ画面全体
 */
export default function App() {
  const [view, setView] = useState<View>("request");
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [saved, setSaved] = useState<SavedRequest[]>([]);

  // 変数の行。どのリクエストからも使う共通の値なので、Draft には入れずにここで持つ。
  // 保存リクエストのエクスポートには含めない。トークンのような値が入るため。
  const [vars, setVars] = useState<HeaderRow[]>(() => [newHeader()]);
  const [varsOpen, setVarsOpen] = useState(false);

  // API タブの内容。仕様の場所と、読み込んだエンドポイントの一覧。
  // 一覧まで保存するのは、パネルを開き直すたびに仕様を取りに行かずに済ませるため。
  const [api, setApi] = useState<ApiState>(emptyApi);

  // 履歴や保存から読み込むたびに増やす値。RequestView の key に渡している。
  // key が変わると作り直されるので、前に表示していたレスポンスが消える。
  // これが無いと、別のリクエストを読み込んだのに前の結果が残り、
  // その結果が今のリクエストのものだと誤読させてしまう。
  const [loadCount, setLoadCount] = useState(0);

  // 履歴から読み込んだレスポンス。作り直した RequestView の初期表示に渡す。
  // 保存リクエストから読み込んだときや、まだ何も読み込んでいないときは undefined。
  const [loadedResponse, setLoadedResponse] = useState<ResponseData | undefined>(undefined);

  // 読み込みが終わるまで true にしない。false の間は保存も走らせない。
  // 空の初期状態をそのまま書き戻して、既存のデータを消してしまうのを防ぐため。
  const [ready, setReady] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // 保存が失敗し続けているあいだ true。同じ知らせを何度も出さないための目印。
  // 再描画のたびに戻ってほしくないので state ではなく ref に置く。
  const saveFailedRef = useRef(false);

  /**
   * トーストを 1 件出す。3 秒後に自動で消える。
   *
   * @param message 表示する文言
   * @param kind 見た目の種類。省略時は `info`
   */
  function notify(message: string, kind: ToastKind = "info") {
    const id = crypto.randomUUID();
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3000);
  }

  /**
   * ストレージへ書き、失敗したらトーストで知らせる。
   *
   * `save` の Promise を放置すると、quota を超えたときに書き込みが拒否されても
   * 画面には何も出ず、保存されていないことに気づけない。
   *
   * ただし Draft の保存は入力のたびに走るので、失敗が続くとトーストが積み上がる。
   * そのため知らせるのは「成功していた状態から失敗に変わったとき」の 1 回だけにして、
   * 書けるようになったらまた知らせられる状態に戻す。
   *
   * @param key ストレージのキー
   * @param value 保存する値
   */
  function persist(key: string, value: unknown) {
    save(key, value)
      .then(() => {
        saveFailedRef.current = false;
      })
      .catch(() => {
        if (saveFailedRef.current) return;
        saveFailedRef.current = true;
        notify("Could not save. Storage may be full.", "danger");
      });
  }

  // 起動時に Draft・履歴・保存リクエストを復元する。
  // Draft だけ normalizeDraft を通すのは、古い形式で保存されている可能性があるため。
  useEffect(() => {
    (async () => {
      const [d, h, s, v, a] = await Promise.all([
        load<Draft>("editor", emptyDraft()),
        load<HistoryEntry[]>("history", []),
        load<SavedRequest[]>("saved", []),
        load<HeaderRow[]>("vars", []),
        load<unknown>("api", null),
      ]);
      setDraft(normalizeDraft(d));
      setHistory(h);
      setSaved(s);
      // 一覧が空でも入力を始められるよう、空行 1 つは必ず置く。
      setVars(Array.isArray(v) && v.length > 0 ? v : [newHeader()]);
      setApi(normalizeApi(a));
      setReady(true);
    })();
  }, []);

  // Draft の自動保存。パネルを閉じても編集内容が残るようにする。
  // 1 文字打つたびに書くと重いので、300ms 待ってからまとめて書く。
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => persist("editor", draft), 300);
    return () => clearTimeout(t);
  }, [draft, ready]);

  // 履歴と保存リクエストは、送信や保存の操作をしたときにしか変わらない。
  // 連続で書き込まれることがないので、Draft と違って遅延させずにそのまま書く。
  useEffect(() => {
    if (ready) persist("history", history);
  }, [history, ready]);

  useEffect(() => {
    if (ready) persist("saved", saved);
  }, [saved, ready]);

  // 変数も入力のたびに変わるので、Draft と同じく少し待ってからまとめて書く。
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => persist("vars", vars), 300);
    return () => clearTimeout(t);
  }, [vars, ready]);

  // 仕様の場所も入力のたびに変わるので、同じく少し待ってから書く。
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => persist("api", api), 300);
    return () => clearTimeout(t);
  }, [api, ready]);

  /**
   * 送信が終わるたびに呼ばれ、履歴に 1 件足す。
   * レスポンスは本文を切り詰めたうえで一緒に残す（{@link HistoryEntry} を参照）。
   *
   * @param result 送信結果。失敗・中断のときは status と timeMs が null で、
   *   `response` は入らない
   */
  function recordHistory(result: {
    status: number | null;
    timeMs: number | null;
    response?: StoredResponse;
  }) {
    setHistory((h) => pushHistory(h, draft, result));
  }

  /**
   * レスポンスから選ばれた値を変数に入れる。同じ名前があれば値を差し替える。
   *
   * @param name 変数の名前
   * @param value 入れる値
   */
  function setVar(name: string, value: string) {
    setVars((v) => setVariable(v, name, value));
    notify(`Saved as {{${name}}}`, "success");
  }

  /**
   * インポートファイルを検証して取り込む。
   * 検証で弾かれた理由をユーザーに伝えたいので、例外はここで受けてトーストに出す。
   *
   * @param text 読み込んだファイルの中身
   */
  function importSaved(text: string) {
    try {
      const incoming = parseSavedFile(text);
      const { items, added, updated, dropped } = mergeSaved(saved, incoming);
      setSaved(items);
      // 上限で落ちた保存があれば、黙って消さずに件数を添える。
      notify(
        `Imported: ${added} added, ${updated} updated${dropped > 0 ? `, ${dropped} oldest removed` : ""}`,
        "success",
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : "Import failed.", "danger");
    }
  }

  /**
   * 現在の Draft に名前を付けて保存する。
   * 同じグループ + 名前がすでにあれば上書きになるので、トーストの文言を変えて知らせる。
   * 上書きかどうかは更新前の一覧で判定する必要があるため、setSaved より先に調べる。
   * 上限に達していて古い保存が押し出されるときは、その名前も添える。
   *
   * @param name 保存リクエストの名前
   * @param group グループ名。グループなしのときは空文字
   */
  function saveRequest(name: string, group: string) {
    const key = savedKey(group, name);
    const exists = saved.some((s) => savedKey(s.group, s.name) === key);
    const evicted = exists ? undefined : evictedBy(saved);
    setSaved((s) => upsertSaved(s, draft, name, group));
    notify(
      exists
        ? `Updated “${name.trim()}”`
        : `Saved “${name.trim()}”${evicted ? ` · removed oldest “${evicted.name}”` : ""}`,
      "success",
    );
  }

  /**
   * 保存リクエストを 1 件消す。消したものの名前をトーストに出すため、先に控えておく。
   *
   * @param id 消す保存リクエストの id。存在しない id なら何も起きない
   */
  function deleteSaved(id: string) {
    const target = saved.find((s) => s.id === id);
    setSaved((s) => s.filter((e) => e.id !== id));
    if (target) notify(`Deleted “${target.name}”`, "danger");
  }

  /**
   * 保存リクエストを 1 件複製する。名前は「元の名前 copy」で、重なれば番号が付く。
   *
   * @param id 複製元の id。存在しない id なら何も起きない
   */
  function duplicateSavedRequest(id: string) {
    const evicted = evictedBy(saved);
    const { items, name } = duplicateSaved(saved, id);
    if (name === null) return;
    setSaved(items);
    notify(
      `Duplicated as “${name}”${evicted ? ` · removed oldest “${evicted.name}”` : ""}`,
      "success",
    );
  }

  /**
   * 履歴や保存から選んだ内容をエディタに読み込み、Request 画面に切り替える。
   *
   * 編集中の内容は確認なしで置き換わる。取り消せないが、Draft は自動保存されており
   * 元の内容も履歴に残っているので、確認を挟むほどの操作ではないと判断している。
   *
   * 複製してから渡すのは、エディタでの編集が履歴や保存済みの中身にまで
   * 及ばないようにするため。
   *
   * @param d 読み込む内容。{@link HistoryEntry} や {@link SavedRequest} を
   *   そのまま渡してよい（Draft 以外の項目は捨てられる）
   * @param response その時のレスポンス。履歴から読み込んだときだけ渡す。
   *   保存リクエストはレスポンスを持たないので省略される
   */
  function loadIntoEditor(d: Draft, response?: StoredResponse) {
    setLoadedResponse(response ? fromStoredResponse(response) : undefined);
    setDraft(normalizeDraft(structuredClone({ ...d })));
    // 表示中のレスポンスは、いま読み込んだリクエストのものではないので消す。
    setLoadCount((n) => n + 1);
    setView("request");
  }

  // ボタンに出す数。いま実際に使える変数（チェックが入っていて名前のあるもの、重複は 1 つ）を数える。
  const varCount = toLookup(vars).size;

  return (
    <div className="app">
      <header className="titlebar">
        <span className="logo">▸_</span>
        <h1>Local API Client</h1>
        <button
          type="button"
          className="ghost varsbtn"
          onClick={() => setVarsOpen(true)}
          title="Variables you can write as {{name}}"
        >
          Variables{varCount > 0 && <span className="count"> {varCount}</span>}
        </button>
      </header>

      <div className="segment" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={view === "request"}
          className={view === "request" ? "seg active" : "seg"}
          onClick={() => setView("request")}
        >
          Request
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "history"}
          className={view === "history" ? "seg active" : "seg"}
          onClick={() => setView("history")}
        >
          History{history.length > 0 && <span className="count"> {history.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "saved"}
          className={view === "saved" ? "seg active" : "seg"}
          onClick={() => setView("saved")}
        >
          Saved{saved.length > 0 && <span className="count"> {saved.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "api"}
          className={view === "api" ? "seg active" : "seg"}
          onClick={() => setView("api")}
          title="Endpoints from an OpenAPI document"
        >
          API
        </button>
      </div>

      {/* Request 画面だけは、隠すときも display: none にしてマウントしたままにする。アンマウントすると送信中のリクエストと表示中のレスポンスが消えてしまい、送信のあいだに History を覗くといった使い方ができなくなるため。 */}
      <div className="view" style={view === "request" ? undefined : { display: "none" }}>
        <RequestView
          key={loadCount}
          initialResponse={loadedResponse}
          draft={draft}
          setDraft={setDraft}
          onSent={recordHistory}
          onSave={saveRequest}
          onNotify={notify}
          savedKeys={saved.map((s) => savedKey(s.group, s.name))}
          groups={[...new Set(saved.map((s) => s.group).filter((g): g is string => !!g))]}
          vars={vars}
          onSetVar={setVar}
        />
      </div>

      {view === "history" && (
        <HistoryView
          entries={history}
          onLoad={loadIntoEditor}
          onDelete={(id) => setHistory((h) => h.filter((e) => e.id !== id))}
          onClear={() => setHistory([])}
        />
      )}

      {view === "saved" && (
        <SavedView
          items={saved}
          onLoad={loadIntoEditor}
          onDelete={deleteSaved}
          onDuplicate={duplicateSavedRequest}
          onImport={importSaved}
        />
      )}

      {view === "api" && <ApiView api={api} onChange={setApi} onLoad={loadIntoEditor} />}

      {varsOpen && <VarsDialog vars={vars} onChange={setVars} onClose={() => setVarsOpen(false)} />}

      <Toasts items={toasts} />

      <footer className="foot">
        No data leaves your machine · stored locally · localhost only
      </footer>
    </div>
  );
}
