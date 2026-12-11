import { useEffect, useRef, useState } from "preact/hooks";
import { createSpecFetch } from "../application/fetchSpec";
import { type ApiState, filterEndpoints, isLoadedLocation } from "../domain/apiState";
import { endpointToDraft, groupEndpoints, parseSpec, specPort } from "../domain/openapi";
import { type Draft, ORIGINS } from "../domain/request";
import { ago } from "./format";

/** {@link ApiView} に渡す値。 */
type Props = {
  /** 入力欄の場所と、読み込み済みの仕様。 */
  api: ApiState;
  /** 場所の入力や、仕様の読み込みで状態が変わったときに呼ぶ。保存は親が行う。 */
  onChange: (next: ApiState) => void;
  /** 一覧のエンドポイントが選ばれたときに呼ぶ。エディタへ読み込むのは親の仕事。 */
  onLoad: (draft: Draft) => void;
};

/**
 * OpenAPI の仕様を読み込んで、エンドポイントの一覧を出す画面。
 *
 * 一覧は保存リクエストへは取り込まない。取り込むと、サーバー側の API が変わっても
 * 古い写しが残り続ける。ここなら Reload でいつでも最新に追従できる。
 *
 * 仕様を取りに行くのは、Load / Reload を押したときだけ。タブを開いただけでは
 * 何も送らない。「送るのはユーザーが送ったものだけ」という前提を崩さないため。
 * 読み込んだ一覧は保存しておくので、パネルを開き直しても取り直さずに出せる。
 *
 * 行を押してもエディタに読み込むだけで、送信はしない。
 *
 * @returns 場所の入力行と、読み込み済みならタグごとにまとめた一覧
 */
export default function ApiView({ api, onChange, onLoad }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());

  // 取得の途中で場所の入力が変わっても、結果を書き戻すときに巻き戻さないよう、最新の値を控える。
  const apiRef = useRef(api);
  apiRef.current = api;

  // 進行中の取得を打ち切るための関数。取得していないときは null。
  const cancelRef = useRef<(() => void) | null>(null);

  // タブを離れたら取得を打ち切る。結果を受け取る画面がもう無いため。
  useEffect(
    () => () => {
      const cancel = cancelRef.current;
      cancelRef.current = null;
      cancel?.();
    },
    [],
  );

  /** 入力欄の場所から仕様を取りに行き、読めたら一覧を差し替える。 */
  async function loadSpec() {
    cancelRef.current?.();
    setError(null);
    setLoading(true);
    const from = { origin: api.origin, path: api.path.trim() };
    const { promise, cancel } = createSpecFetch(from.origin, from.path);
    cancelRef.current = cancel;
    const outcome = await promise;
    // 別の取得に置き換わったか、タブを離れたあとなら、この結果は使わない。
    if (cancelRef.current !== cancel) return;
    cancelRef.current = null;
    setLoading(false);

    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    try {
      const spec = parseSpec(outcome.text);
      onChange({ ...apiRef.current, loaded: { ...from, at: Date.now(), spec } });
    } catch (e) {
      // 読めなかったときは、前の一覧を残したまま理由だけ出す。
      setError(e instanceof Error ? e.message : "Could not read the spec.");
    }
  }

  /** 進行中の取得を打ち切る。 */
  function cancelLoad() {
    const cancel = cancelRef.current;
    cancelRef.current = null;
    cancel?.();
    setLoading(false);
  }

  /**
   * グループの開閉を切り替える。
   *
   * @param key グループの目印
   */
  function toggleGroup(key: string) {
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const loaded = api.loaded;
  const shown = loaded ? filterEndpoints(loaded.spec.endpoints, filter) : [];
  const grouped = groupEndpoints(shown);

  // タグが 1 つも無いときは見出しを出さない。全部が同じ見出しの下に並ぶだけになるため。
  const hasGroups = grouped.some(([g]) => g !== undefined);

  return (
    <section className="card list">
      <div className="urlrow">
        <div className="urlbox">
          <select
            className="origin"
            value={api.origin}
            onChange={(e) => onChange({ ...api, origin: e.currentTarget.value })}
            aria-label="Origin of the spec (locked to localhost)"
          >
            {ORIGINS.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <input
            className="path mono"
            value={api.path}
            onInput={(e) => onChange({ ...api, path: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !loading) loadSpec();
            }}
            placeholder=":8000/openapi.json"
            spellcheck={false}
            aria-label="Port and path of the OpenAPI document"
          />
        </div>
        <button
          type="button"
          className="btn specbtn"
          onClick={loading ? cancelLoad : loadSpec}
          title="Fetch the OpenAPI document (JSON) from this location"
        >
          {loading ? "Cancel" : isLoadedLocation(api) ? "Reload" : "Load"}
        </button>
      </div>

      {error && <div className="error">{error}</div>}

      {!loaded && !error && (
        <div className="empty">
          Enter where your server serves its OpenAPI document as JSON,
          <br />
          for example <span className="mono">:8000/openapi.json</span>, and press Load.
          <br />
          <span className="note">
            Click an endpoint to load it into the editor. Nothing is sent until you press Send.
          </span>
        </div>
      )}

      {loaded && (
        <>
          <div className="apihead">
            <span className="iname">{loaded.spec.title || "Untitled API"}</span>
            {loaded.spec.version !== "" && <span className="meta">{loaded.spec.version}</span>}
            <div className="spacer" />
            <span className="note">
              {loaded.spec.endpoints.length} endpoint{loaded.spec.endpoints.length === 1 ? "" : "s"}{" "}
              · {ago(loaded.at)}
            </span>
          </div>
          {loaded.spec.endpoints.length > 0 && (
            <input
              className="findinput apifilter"
              type="text"
              value={filter}
              onInput={(e) => setFilter(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && filter !== "") setFilter("");
              }}
              placeholder="Filter by method, path or summary"
              aria-label="Filter endpoints"
              spellcheck={false}
            />
          )}
          {loaded.spec.endpoints.length === 0 && (
            <div className="empty">This spec has no endpoints the editor can send.</div>
          )}
          {loaded.spec.endpoints.length > 0 && shown.length === 0 && (
            <div className="empty">No endpoint matches “{filter.trim()}”.</div>
          )}
          {grouped.map(([g, members]) => {
            // タグなしのかたまりにも目印が要る。タグ名には現れない \u0000 で始めて衝突を避ける。
            const key = g ?? "\u0000untagged";
            // 絞り込み中は畳んだグループも開く。畳んだ中に答えがあると、見つからないように見えるため。
            const isClosed = filter.trim() === "" && closed.has(key);
            return (
              <div key={key}>
                {hasGroups && (
                  <button
                    type="button"
                    className="groupheader"
                    onClick={() => toggleGroup(key)}
                    aria-expanded={!isClosed}
                  >
                    <span className={isClosed ? "jarr" : "jarr jopen"}>▶</span>
                    <span className="gname">{g ?? "Untagged"}</span>
                    <span className="count">{members.length}</span>
                  </button>
                )}
                {!isClosed &&
                  members.map((ep) => (
                    <div className="item" key={`${ep.method} ${ep.path}`}>
                      <button
                        type="button"
                        className="itemmain apiitem"
                        onClick={() =>
                          onLoad(endpointToDraft(ep, loaded.origin, specPort(loaded.path)))
                        }
                        title="Load into editor"
                      >
                        <span className={`imethod mono m-${ep.method}`}>{ep.method}</span>
                        <span className={ep.deprecated ? "ipath mono gone" : "ipath mono"}>
                          {ep.path}
                        </span>
                        {ep.summary !== "" && <span className="isummary">{ep.summary}</span>}
                      </button>
                    </div>
                  ))}
              </div>
            );
          })}
          <div className="listfoot">
            <span className="note">
              From {loaded.origin}
              {loaded.path}. Click an endpoint to load it into the editor; nothing is sent until you
              press Send.
              {loaded.spec.dropped > 0 &&
                ` ${loaded.spec.dropped.toLocaleString()} endpoint${loaded.spec.dropped === 1 ? " was" : "s were"} left out.`}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
