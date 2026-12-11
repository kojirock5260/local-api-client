/**
 * 画面に一度に出す本文の上限（文字数）。
 *
 * 送信時の {@link RESPONSE_LIMIT}（1MB）や履歴の {@link BODY_LIMIT}（30KB）とは別物で、
 * 受け取った本文のうち DOM に載せる量の上限。1MB の文字列を 1 つの pre に入れると
 * 折り返しの計算でパネルが数秒固まる。特に改行の無い JSON は全体が 1 行になって重い。
 * Copy と Download は全文を使うので、ここで切っても失われない。
 */
export const PREVIEW_LIMIT = 100_000;

/** ツリー表示で、1 つの階層に一度に出す子の数の上限。 */
export const TREE_CHILDREN_LIMIT = 200;

/**
 * 画面に出す分だけを切り出す。
 *
 * @param text 本文
 * @param limit 出す文字数の上限。省略時は {@link PREVIEW_LIMIT}
 * @returns `shown` は出す文字列、`hidden` は隠した文字数。上限内なら hidden は 0
 */
export function previewText(
  text: string,
  limit: number = PREVIEW_LIMIT,
): { shown: string; hidden: number } {
  if (text.length <= limit) return { shown: text, hidden: 0 };
  return { shown: text.slice(0, limit), hidden: text.length - limit };
}

/**
 * 画面に出す本文の範囲を決める。検索で見つかった場所が先頭の範囲の外にあるときに、
 * そこを含む範囲へ切り替えるために使う。
 *
 * 範囲は「見つかった場所を中心に」ではなく、上限ごとの区切り（ページ）で決める。
 * 中心にすると、次の一致へ進むたびに範囲が少しずつずれて、そのたびに上限いっぱいの
 * 文字を描き直すことになる。区切りで決めれば、同じ区切りの中を移動している間は
 * 描き直しが起きない。
 *
 * 最後の区切りは末尾に寄せる。端数だけの短い範囲を出さないため。
 *
 * @param length 本文の長さ
 * @param focus 必ず範囲に入れたい場所。無ければ先頭から出す
 * @param limit 出す文字数の上限。省略時は {@link PREVIEW_LIMIT}
 * @returns 出す範囲。`from` は含み、`to` は含まない
 */
export function previewRange(
  length: number,
  focus: { start: number; end: number } | null,
  limit: number = PREVIEW_LIMIT,
): { from: number; to: number } {
  if (length <= limit) return { from: 0, to: length };
  if (focus === null) return { from: 0, to: limit };
  const from = Math.min(Math.floor(focus.start / limit) * limit, length - limit);
  // 区切りをまたぐ一致は、終わりまで入るように後ろを延ばす。
  return { from, to: Math.min(length, Math.max(from + limit, focus.end)) };
}

/**
 * ツリーで、指定した子が入る表示範囲を決める。検索で見つかった子が
 * いま出している範囲の外にあるときに、そこへ飛ぶために使う。
 *
 * @param index 見せたい子の位置
 * @param size 一度に出す数。省略時は {@link TREE_CHILDREN_LIMIT}
 * @returns 出す範囲。`from` は含み、`to` は含まない
 */
export function childRange(
  index: number,
  size: number = TREE_CHILDREN_LIMIT,
): { from: number; to: number } {
  const from = Math.floor(Math.max(0, index) / size) * size;
  return { from, to: from + size };
}
