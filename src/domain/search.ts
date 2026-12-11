/**
 * 一度に数える一致の上限。
 *
 * 1MB の本文で 1 文字を探すと一致は数十万件になる。数えるだけなら軽いが、
 * その全部に印を付けて描画するとパネルが固まる。上限に達したら数えるのをやめ、
 * 画面には「1000+」のように、まだ先があることだけを伝える。
 */
export const MATCH_LIMIT = 1000;

/**
 * 本文の中で見つかった一致。
 *
 * 長さを一致ごとに持たないのは、どの一致も検索語と同じ長さになるため
 * （{@link findInText} を参照）。
 */
export type TextMatches = {
  /** 一致の開始位置。本文の先頭からの文字数（UTF-16 の単位）で、昇順に並ぶ。 */
  starts: number[];
  /** 一致 1 件の長さ。検索語の長さと同じ。 */
  length: number;
  /** 上限に達して数えるのをやめたなら true。実際の件数は `starts` より多い。 */
  capped: boolean;
};

/**
 * 検索語を、正規表現の中でそのままの文字として扱えるようにする。
 *
 * @param text 検索語
 * @returns 記号の前にバックスラッシュを足した文字列
 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 本文から検索語を探す。大文字と小文字は区別しない。
 *
 * `toLowerCase()` した文字列同士を比べる方法は使わない。小文字にすると長さが変わる
 * 文字（`İ` など）があり、そこから後ろの位置がずれて、印が違う場所に付くため。
 * 正規表現の `i` フラグ（`u` なし）は 1 文字ずつ比べるので、位置も長さもずれない。
 *
 * 一致は重ならない。`aaa` から `aa` を探すと 1 件になる。
 *
 * @param text 探される本文
 * @param query 検索語。空文字なら一致なしを返す
 * @param limit 数える件数の上限。省略時は {@link MATCH_LIMIT}
 * @returns 一致の位置。上限を超えて見つかったときは `capped` が true
 */
export function findInText(text: string, query: string, limit: number = MATCH_LIMIT): TextMatches {
  if (query === "") return { starts: [], length: 0, capped: false };
  const re = new RegExp(escapeRegExp(query), "gi");
  const starts: number[] = [];
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (starts.length === limit) return { starts, length: query.length, capped: true };
    starts.push(m.index);
  }
  return { starts, length: query.length, capped: false };
}

/** 表示用に切り分けた 1 片。`match` は一致の番号（`starts` の添字）で、一致でなければ null。 */
export type Part = { text: string; match: number | null };

/**
 * 本文の一部を、一致している所とそれ以外に切り分ける。印を付けて描画するために使う。
 *
 * 範囲の端をまたぐ一致は、印を付けずに普通の文字として出す。
 * 半分だけ印が付くと、検索語と違う文字列に印が付いて見えるため。
 *
 * @param text 本文の全体
 * @param from 出す範囲の始まり（含む）
 * @param to 出す範囲の終わり（含まない）
 * @param matches {@link findInText} が返した一致
 * @returns 順につなげると `text.slice(from, to)` になる断片の列。範囲が空なら空配列
 */
export function splitByMatches(
  text: string,
  from: number,
  to: number,
  matches: TextMatches,
): Part[] {
  const parts: Part[] = [];
  let at = from;
  for (let i = firstAtOrAfter(matches.starts, from); i < matches.starts.length; i++) {
    const start = matches.starts[i];
    const end = start + matches.length;
    if (end > to) break;
    if (start > at) parts.push({ text: text.slice(at, start), match: null });
    parts.push({ text: text.slice(start, end), match: i });
    at = end;
  }
  if (at < to) parts.push({ text: text.slice(at, to), match: null });
  return parts;
}

/**
 * 昇順の配列から、指定した値以上になる最初の添字を二分探索で探す。
 *
 * 先頭から順に探さないのは、本文の後ろのほうを表示しているときに、
 * 描画のたびに手前の一致を全部読み飛ばすことになるため。
 *
 * @param sorted 昇順に並んだ数値
 * @param value 探す下限
 * @returns 最初に `value` 以上になる添字。無ければ `sorted.length`
 */
function firstAtOrAfter(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * ツリー表示での一致 1 件。
 *
 * `path` はルートからのキーの並び。配列の要素は添字を文字列にしたものが入る。
 * `on` は、そのキー名に一致したのか、値に一致したのかを表す。
 */
export type TreeMatch = { path: string[]; on: "key" | "value" };

/** 走査の途中で持つ、ルートまでの道のり。一致したときだけ配列に直す。 */
type Trail = { key: string; parent: Trail | null };

/**
 * パース済みの JSON から検索語を探す。キー名と、葉の値（文字列・数値・真偽値・null）が対象。
 *
 * 件数の数え方は本文の検索と違い、「検索語を含むキーや値の数」になる。
 * 1 つの値の中に検索語が何度出てきても 1 件。ツリーでは値を 1 行として見るので、
 * 行き先が行であるほうが次へ・前へで迷わない。
 *
 * 配列の添字は探さない。画面には `0:` のように出ているが、データではないため。
 *
 * 再帰で書かないのは、深い入れ子でスタックを使い切らないため。
 * 道のりを配列で持ち回らないのは、要素が数十万あるときに配列を作りすぎるため。
 *
 * @param value パース済みの値
 * @param query 検索語。空文字なら一致なしを返す
 * @param limit 数える件数の上限。省略時は {@link MATCH_LIMIT}
 * @returns 画面に並ぶ順（上から下）の一致。上限を超えて見つかったときは `capped` が true
 */
export function findInJson(
  value: unknown,
  query: string,
  limit: number = MATCH_LIMIT,
): { matches: TreeMatch[]; capped: boolean } {
  const matches: TreeMatch[] = [];
  if (query === "") return { matches, capped: false };
  // g を付けない。付けると test のたびに lastIndex が進み、同じ文字列でも結果が変わる。
  const re = new RegExp(escapeRegExp(query), "i");

  // 取り出す順が画面の順になるよう、子は逆順に積む。
  const stack: { trail: Trail | null; value: unknown; named: boolean }[] = [
    { trail: null, value, named: false },
  ];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const isObj = node.value !== null && typeof node.value === "object";

    if (node.named && node.trail !== null && re.test(node.trail.key)) {
      if (matches.length === limit) return { matches, capped: true };
      matches.push({ path: toPath(node.trail), on: "key" });
    }

    if (!isObj) {
      if (re.test(leafLabel(node.value))) {
        if (matches.length === limit) return { matches, capped: true };
        matches.push({ path: toPath(node.trail), on: "value" });
      }
      continue;
    }

    if (Array.isArray(node.value)) {
      for (let i = node.value.length - 1; i >= 0; i--) {
        stack.push({
          trail: { key: String(i), parent: node.trail },
          value: node.value[i],
          named: false,
        });
      }
    } else {
      const entries = Object.entries(node.value as Record<string, unknown>);
      for (let i = entries.length - 1; i >= 0; i--) {
        stack.push({
          trail: { key: entries[i][0], parent: node.trail },
          value: entries[i][1],
          named: true,
        });
      }
    }
  }
  return { matches, capped: false };
}

/**
 * 道のりを、ルートからのキーの配列に直す。
 *
 * @param trail 葉からルートへ向かう連結。ルートなら null
 * @returns ルートから順に並べたキー。ルートなら空配列
 */
function toPath(trail: Trail | null): string[] {
  const path: string[] = [];
  for (let t = trail; t !== null; t = t.parent) path.push(t.key);
  return path.reverse();
}

/**
 * 葉の値を、ツリーに出ているとおりの文字列にする。検索と印付けの両方で同じものを使う。
 *
 * 文字列の引用符は含めない。画面には `"abc"` と出るが、引用符はデータではないため。
 *
 * @param value 葉の値。文字列・数値・真偽値・null のいずれか
 * @returns 画面に出る文字列
 */
export function leafLabel(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

/**
 * 「次へ」「前へ」で移る先の番号を決める。端まで行ったら反対側へ回る。
 *
 * @param current いまの番号
 * @param count 一致の件数
 * @param delta 進む向き。次へは 1、前へは -1
 * @returns 移った先の番号。一致が無ければ 0
 */
export function stepMatch(current: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return 0;
  return (((current + delta) % count) + count) % count;
}
