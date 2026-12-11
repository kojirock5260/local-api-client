import type { Draft, HeaderRow } from "./request";

/**
 * 変数（`{{name}}`）の置き換え。
 *
 * 変数の一覧は、ヘッダーと同じ行の形（{@link HeaderRow}）をそのまま使う。
 * `key` が名前、`value` が値で、チェックを外した行は無いものとして扱う。
 *
 * 置き換えは送信と cURL 出力の直前に 1 回だけ行い、編集中の Draft には書き戻さない。
 * 保存や履歴に残るのは `{{token}}` と書かれたままのリクエストなので、
 * トークンを取り直しても保存済みのリクエストを直す必要がなく、
 * エクスポートファイルにトークンそのものが入ることもない。
 */

/**
 * `{{name}}` を拾う正規表現。波括弧の内側の前後の空白は名前に含めない。
 * 名前に使える文字は絞らない。波括弧さえ含まなければ、空白入りでも通る。
 */
const PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/**
 * 行の一覧を、名前から値を引ける形にする。
 *
 * 同じ名前が複数あるときは、下にある行が勝つ。上から順に上書きしていくだけで決まり、
 * 「一覧のいちばん下が今の値」と覚えられるため。
 *
 * @param vars 変数の行。チェックを外した行と名前が空の行は使わない
 * @returns 名前（前後の空白を落としたもの）から値への対応
 */
export function toLookup(vars: HeaderRow[]): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const v of vars) {
    const name = v.key.trim();
    if (v.enabled && name !== "") lookup.set(name, v.value);
  }
  return lookup;
}

/**
 * 文字列の中の `{{name}}` を値に置き換える。
 *
 * 定義されていない名前は、書かれたまま残す。エラーにしないのは、テンプレートの文面を
 * そのまま送りたい場合のように、`{{...}}` が変数のつもりでないこともあるため。
 * 残した名前は `missing` に集めるので、呼び出し側はそれを見て知らせることができる。
 *
 * 値の中にさらに `{{...}}` があっても、もう一度は置き換えない。
 * 互いを指し合う変数で止まらなくなるのを避けるため。
 *
 * @param text 置き換える前の文字列
 * @param lookup {@link toLookup} が返した対応
 * @param missing 定義されていなかった名前を足していく先。要らなければ省略する
 * @returns 置き換え後の文字列
 */
export function substitute(
  text: string,
  lookup: Map<string, string>,
  missing?: Set<string>,
): string {
  return text.replace(PATTERN, (whole, inner: string) => {
    const name = inner.trim();
    if (name === "") return whole;
    const value = lookup.get(name);
    if (value === undefined) {
      missing?.add(name);
      return whole;
    }
    return value;
  });
}

/**
 * Draft の中の変数をすべて置き換えた、送信用の Draft を作る。元の Draft は書き換えない。
 *
 * 置き換えるのはパス・ヘッダー・ボディ（Fields と Form の行、Raw のテキスト）。
 * オリジンとメソッドは対象にしない。オリジンは決められた候補から選ばせる項目で、
 * 文字列の差し込みで送信先を変えられるようにはしない。パスに差し込んだ結果は、
 * これまでどおり送信時の `buildUrl` がホスト名を検証する。
 *
 * `missing` には、実際に送られる部分で定義が見つからなかった名前だけを入れる。
 * チェックを外したヘッダーや、GET では送られないボディの中の名前まで知らせても、
 * 直す必要のないものを直させるだけになるため。
 *
 * @param draft 編集中の Draft
 * @param vars 変数の行
 * @returns `draft` は置き換え済みの Draft、`missing` は定義されていなかった名前（出てきた順、重複なし）
 */
export function resolveDraft(draft: Draft, vars: HeaderRow[]): { draft: Draft; missing: string[] } {
  const lookup = toLookup(vars);
  const missing = new Set<string>();

  /**
   * 行のキーと値を置き換える。
   *
   * @param r 置き換える行
   * @param sent この行が実際に送られるかどうか。送られない行の未定義は数えない
   * @returns 置き換え後の行。id と enabled はそのまま
   */
  const row = (r: HeaderRow, sent: boolean): HeaderRow => ({
    ...r,
    key: substitute(r.key, lookup, sent ? missing : undefined),
    value: substitute(r.value, lookup, sent ? missing : undefined),
  });
  /**
   * その行が送信に使われるかどうか。送信側の判定（有効で、キーが空でない）に合わせる。
   *
   * @param r 調べる行
   * @returns 送られる行なら true
   */
  const isSent = (r: HeaderRow) => r.enabled && r.key.trim() !== "";

  const hasBody = draft.method !== "GET" && draft.method !== "HEAD";
  const rawSent = hasBody && draft.bodyMode === "raw";
  const rowsSent = hasBody && draft.bodyMode !== "raw";

  const resolved: Draft = {
    ...draft,
    path: substitute(draft.path, lookup, missing),
    headers: draft.headers.map((h) => row(h, isSent(h))),
    bodyFields: draft.bodyFields.map((f) => row(f, rowsSent && isSent(f))),
    body: substitute(draft.body, lookup, rawSent ? missing : undefined),
  };
  return { draft: resolved, missing: [...missing] };
}

/**
 * 変数に値を入れる。同じ名前の行があれば値を差し替え、なければ末尾に足す。
 * 渡された配列は書き換えない。
 *
 * 差し替えるのは、その名前で今効いている行（チェックの入ったもののうち、いちばん下）。
 * チェックを外した行しか無ければ、いちばん下のものを差し替えてチェックを入れ直す。
 * 行を足すのではなく差し替えるのは、トークンを取り直すたびに同じ名前の行が
 * 増えていかないようにするため。
 *
 * @param vars いまの変数の行
 * @param name 変数の名前。前後の空白は落とす。空なら何も変えない
 * @param value 入れる値
 * @param id 新しく足す行の id。テストから固定するための差し込み口
 * @returns 値を入れたあとの、新しい配列
 */
export function setVariable(
  vars: HeaderRow[],
  name: string,
  value: string,
  id: string = crypto.randomUUID(),
): HeaderRow[] {
  const key = name.trim();
  if (key === "") return vars;

  // その名前で今効いている行を探す。チェックの入った行を優先し、同じ条件なら下の行を取る。
  let target: HeaderRow | undefined;
  for (const v of vars) {
    if (v.key.trim() !== key) continue;
    if (v.enabled || target === undefined || !target.enabled) target = v;
  }

  if (target === undefined) {
    // 空行が残っていれば、その手前に入れる。足した行が空行の下に隠れないようにするため。
    let at = vars.length;
    while (at > 0 && vars[at - 1].key === "" && vars[at - 1].value === "") at--;
    const added: HeaderRow = { id, key, value, enabled: true };
    return [...vars.slice(0, at), added, ...vars.slice(at)];
  }
  const hit = target.id;
  return vars.map((v) => (v.id === hit ? { ...v, key, value, enabled: true } : v));
}

/**
 * JSON の葉の値を、変数に入れる文字列にする。
 * 文字列は引用符なしの中身そのまま、数値・真偽値・null は JSON での書き方にする。
 *
 * @param value レスポンスの JSON から選ばれた値。オブジェクトと配列は渡さない前提
 * @returns 変数の値として使う文字列
 */
export function leafText(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}
