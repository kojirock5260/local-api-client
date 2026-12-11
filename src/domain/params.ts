import { type HeaderRow, newHeader } from "./request";

/**
 * Params タブの行と、パス欄のクエリ文字列を揃えるための関数群。
 *
 * 送信に使うのは常にパス欄の文字列で、行はその見え方にすぎない。
 * 行のほうを正にすると、送信・cURL・履歴のすべてが「行からクエリを組み立てる」処理に
 * 依存することになり、パス欄に打った文字と実際に飛ぶ URL がずれる余地が生まれるため。
 *
 * 行に出すのはクエリの生の文字で、パーセントエンコードの解釈はしない。
 * `a+b` と `a%20b` のように、解釈すると同じになる書き分けを勝手に潰さないため。
 * 行を 1 つ編集したときも、書き換えるのはその行に対応する部分だけにしてある。
 */

/** パスを、クエリより前・クエリ・フラグメントに分けたもの。 */
type Parts = {
  /** `?` より前。ポートとパス */
  base: string;
  /** `?` と `#` のあいだ。`?` が無ければ空文字 */
  query: string;
  /** `#` 以降。`#` を含む。無ければ空文字 */
  hash: string;
};

/**
 * パスを 3 つに分ける。
 *
 * 先に `#` を探すのは、フラグメントの中の `?` をクエリの始まりと取り違えないため。
 *
 * @param path パス欄の文字列
 * @returns 分けた結果。つなげると元の文字列に戻る（`?` だけは query が空なら落ちる）
 */
function split(path: string): Parts {
  const h = path.indexOf("#");
  const main = h < 0 ? path : path.slice(0, h);
  const hash = h < 0 ? "" : path.slice(h);
  const q = main.indexOf("?");
  return q < 0
    ? { base: main, query: "", hash }
    : { base: main.slice(0, q), query: main.slice(q + 1), hash };
}

/**
 * パスのクエリを `&` で区切った断片の配列にする。
 * `a=1&&b=2` のような空の断片は捨てる。行にしても編集の手がかりにならないため。
 *
 * @param path パス欄の文字列
 * @returns `"a=1"` のような断片の配列。クエリが無ければ空配列
 */
export function querySegments(path: string): string[] {
  return split(path)
    .query.split("&")
    .filter((s) => s !== "");
}

/**
 * 断片を並べ直したパスを作る。クエリより前とフラグメントは元のまま残す。
 *
 * @param path 元のパス
 * @param segments 新しい断片の並び
 * @returns 組み直したパス。断片が無ければ `?` ごと落とす
 */
function withSegments(path: string, segments: string[]): string {
  const { base, hash } = split(path);
  return segments.length > 0 ? `${base}?${segments.join("&")}${hash}` : `${base}${hash}`;
}

/**
 * 断片をキーと値に分ける。最初の `=` で切るので、値の中の `=` はそのまま残る。
 *
 * @param segment `"a=1"` のような断片
 * @returns キーと値。`=` が無ければ値は空文字
 */
function toPair(segment: string): { key: string; value: string } {
  const eq = segment.indexOf("=");
  return eq < 0
    ? { key: segment, value: "" }
    : { key: segment.slice(0, eq), value: segment.slice(eq + 1) };
}

/**
 * 行に打たれたキーを、クエリに置ける形にする。
 *
 * 置き換えるのはクエリの区切りとして働く 3 文字だけ。そのまま書くと `a&b` というキーが
 * 2 つのパラメータに割れてしまう。それ以外の文字は、送信時に URL が解釈するのに任せる。
 *
 * @param key 行のキー
 * @returns `&` `#` `=` をパーセントエンコードした文字列
 */
function escapeKey(key: string): string {
  return key.replace(/[&#=]/g, (c) => (c === "&" ? "%26" : c === "#" ? "%23" : "%3D"));
}

/**
 * 行に打たれた値を、クエリに置ける形にする。値の中の `=` は区切りにならないので残す。
 *
 * @param value 行の値
 * @returns `&` `#` をパーセントエンコードした文字列
 */
function escapeValue(value: string): string {
  return value.replace(/[&#]/g, (c) => (c === "&" ? "%26" : "%23"));
}

/**
 * その行がクエリに断片を持つかどうか。
 * チェックを外した行と、キーも値も空の行は、パスに何も書かない。
 *
 * @param row 調べる行
 * @returns パスに断片があるはずの行なら true
 */
function isLive(row: HeaderRow): boolean {
  return row.enabled && (row.key !== "" || row.value !== "");
}

/**
 * 行を断片の文字列にする。
 *
 * 値が空のときは `key=` と書く。ただし元の断片が `=` なしの `key` だったときは、
 * その形を保つ。`?debug` と `?debug=` を別物として扱うサーバーがあるので、
 * キーを直しただけで書き方が変わらないようにするため。
 *
 * @param row 書き出す行
 * @param old いまパスにある、この行の断片。新しく足す行なら undefined
 * @returns `"key=value"` の形の断片
 */
function toSegment(row: HeaderRow, old: string | undefined): string {
  const bare = row.value === "" && old !== undefined && !old.includes("=");
  return bare ? escapeKey(row.key) : `${escapeKey(row.key)}=${escapeValue(row.value)}`;
}

/**
 * 行の並びを、パスのクエリに合わせ直す。食い違ったときはパスを正とする。
 *
 * 断片を持つ行（{@link isLive}）を上から順に、クエリの断片と 1 対 1 で突き合わせる。
 * - 中身が同じなら行をそのまま返す。id が変わらないので、入力中のフォーカスも外れない
 * - 違っていれば、その行のキーと値を断片のものに書き換える
 * - 断片のほうが少なければ、余った行は消す
 * - 断片のほうが多ければ、行を足す。末尾の空行より手前に入れる
 *
 * チェックを外した行と空行はパスに現れないので、位置を変えずに残す。
 *
 * 「中身が同じ」は、行の文字を {@link escapeKey} と {@link escapeValue} に通したものと
 * 比べて判断する。行に `a&b` と打った人には、パス側が `a%26b` になっても
 * 打ったままの `a&b` を見せ続けるため。
 *
 * @param rows いまの行。古い保存データには無いので undefined でもよい
 * @param path パス欄の文字列
 * @returns パスと揃った行の並び。必ず 1 行以上ある（何も無ければ空行 1 つ）
 */
export function reconcileParams(rows: HeaderRow[] | undefined, path: string): HeaderRow[] {
  const pairs = querySegments(path).map(toPair);
  const out: HeaderRow[] = [];
  let used = 0;

  for (const row of rows ?? []) {
    if (!isLive(row)) {
      out.push(row);
      continue;
    }
    if (used >= pairs.length) continue;
    const pair = pairs[used++];
    const same = escapeKey(row.key) === pair.key && escapeValue(row.value) === pair.value;
    out.push(same ? row : { ...row, key: pair.key, value: pair.value });
  }

  const extra = pairs.slice(used).map((pair) => ({ ...newHeader(), ...pair }));
  if (extra.length > 0) {
    let at = out.length;
    while (at > 0 && out[at - 1].enabled && out[at - 1].key === "" && out[at - 1].value === "") {
      at--;
    }
    out.splice(at, 0, ...extra);
  }

  return out.length > 0 ? out : [newHeader()];
}

/**
 * 行を 1 つ書き換え、パスのクエリにも反映する。
 *
 * 書き換えるのはその行に対応する断片だけで、ほかの断片には触れない。
 * チェックを外せば断片を抜き、入れ直せば元の位置に戻す。
 *
 * @param path いまのパス
 * @param rows いまの行。{@link reconcileParams} を通して、パスと揃えてあること
 * @param id 書き換える行の id。見つからなければ何も変えない
 * @param patch 変えたい項目だけを持つオブジェクト
 * @returns 書き換え後のパスと行
 */
export function editParam(
  path: string,
  rows: HeaderRow[],
  id: string,
  patch: Partial<HeaderRow>,
): { path: string; params: HeaderRow[] } {
  const index = rows.findIndex((r) => r.id === id);
  if (index < 0) return { path, params: rows };

  const current = rows[index];
  const next = { ...current, ...patch };
  const segments = querySegments(path);
  // この行より上にある、断片を持つ行の数が、そのままクエリの中での位置になる。
  const at = rows.slice(0, index).filter(isLive).length;
  const had = isLive(current);
  const has = isLive(next);

  if (has) {
    const segment = toSegment(next, had ? segments[at] : undefined);
    if (had) segments[at] = segment;
    else segments.splice(at, 0, segment);
  } else if (had) {
    segments.splice(at, 1);
  }

  return {
    // 断片を持たない行（チェックを外した行や空行）の編集では、パスに触れない。
    path: had || has ? withSegments(path, segments) : path,
    params: rows.map((r) => (r.id === id ? next : r)),
  };
}

/**
 * 行を 1 つ消し、対応する断片もパスから抜く。
 * 最後の 1 行だけは消さずに空行へ戻す。ヘッダーの一覧と同じ扱い。
 *
 * @param path いまのパス
 * @param rows いまの行。{@link reconcileParams} を通して、パスと揃えてあること
 * @param id 消す行の id。見つからなければ何も変えない
 * @returns 消したあとのパスと行
 */
export function removeParam(
  path: string,
  rows: HeaderRow[],
  id: string,
): { path: string; params: HeaderRow[] } {
  const index = rows.findIndex((r) => r.id === id);
  if (index < 0) return { path, params: rows };

  const rest = rows.filter((r) => r.id !== id);
  const params = rest.length > 0 ? rest : [newHeader()];
  if (!isLive(rows[index])) return { path, params };

  const segments = querySegments(path);
  segments.splice(rows.slice(0, index).filter(isLive).length, 1);
  return { path: withSegments(path, segments), params };
}
