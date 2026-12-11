import { type ApiEndpoint, type ApiSpec, restoreSpec } from "./openapi";
import { ORIGINS } from "./request";

/**
 * API タブが覚えておく内容。そのままストレージに保存する。
 *
 * 入力欄の場所（`origin` と `path`）と、仕様を読み込んだ場所（`loaded`）を分けて持つ。
 * 入力欄は打っている途中で変わるので、一覧のエンドポイントをエディタへ読み込むときに
 * そちらを使うと、打ちかけのポートへ向けたリクエストになってしまう。
 */
export type ApiState = {
  /** 入力欄のオリジン。 */
  origin: string;
  /** 入力欄の、仕様の場所。`:8000/openapi.json` のようにポートを含むパス。 */
  path: string;
  /** 読み込んだ仕様と、その読み込み元・時刻。まだ読み込んでいなければ null。 */
  loaded: { origin: string; path: string; at: number; spec: ApiSpec } | null;
};

/**
 * 初期状態。場所は空で、何も読み込んでいない。
 *
 * @returns 空の {@link ApiState}
 */
export const emptyApi = (): ApiState => ({ origin: ORIGINS[0], path: "", loaded: null });

/**
 * ストレージから読んだ値を、現在の形に整える。合わない項目は初期値で補う。
 *
 * 仕様の中身まで確かめるのは、形の崩れた一覧を画面に流すと描画で落ちるため。
 * 読み込み済みの仕様が使えなければ捨てる。Reload で取り直せるので、救う必要はない。
 *
 * @param value ストレージから読んだ値。undefined や、別の形の値でもよい
 * @returns 全項目が揃った {@link ApiState}
 */
export function normalizeApi(value: unknown): ApiState {
  const base = emptyApi();
  if (value === null || typeof value !== "object") return base;
  const v = value as Record<string, unknown>;
  const isOrigin = (o: unknown): o is string => (ORIGINS as readonly unknown[]).includes(o);

  let loaded: ApiState["loaded"] = null;
  if (v.loaded !== null && typeof v.loaded === "object") {
    const l = v.loaded as Record<string, unknown>;
    const spec = restoreSpec(l.spec);
    if (spec && isOrigin(l.origin) && typeof l.path === "string" && typeof l.at === "number") {
      loaded = { origin: l.origin, path: l.path, at: l.at, spec };
    }
  }
  return {
    origin: isOrigin(v.origin) ? v.origin : base.origin,
    path: typeof v.path === "string" ? v.path : base.path,
    loaded,
  };
}

/**
 * 入力欄の場所が、いま出している一覧の読み込み元と同じかどうか。
 * ボタンの文言を「Load」と「Reload」で出し分けるのに使う。
 *
 * @param state API タブの状態
 * @returns 読み込み済みで、場所が同じなら true。前後の空白の違いは無視する
 */
export function isLoadedLocation(state: ApiState): boolean {
  return (
    state.loaded !== null &&
    state.loaded.origin === state.origin &&
    state.loaded.path.trim() === state.path.trim()
  );
}

/**
 * エンドポイントを文字で絞り込む。メソッド・パス・説明・タグのどれかに含まれていれば残す。
 *
 * 空白で区切った語はすべて含むものだけを残す。`get users` で
 * 「GET で、users を含むもの」を探せるようにするため。大文字と小文字は区別しない。
 *
 * @param endpoints 仕様から取り出したエンドポイント
 * @param text 絞り込みの文字。空や空白だけなら全件を返す
 * @returns 条件に合うエンドポイント。順番は元のまま
 */
export function filterEndpoints(endpoints: ApiEndpoint[], text: string): ApiEndpoint[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return endpoints;
  return endpoints.filter((ep) => {
    const hay = `${ep.method} ${ep.path} ${ep.summary} ${ep.tag ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
