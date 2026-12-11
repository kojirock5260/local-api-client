/**
 * 要素が、スクロールする入れ物の見えている範囲に入るようにする。
 *
 * `scrollIntoView` を使わないのは、入れ物だけでなくパネル全体まで動かしてしまい、
 * 検索欄が画面の外へ流れることがあるため。ここでは本文の枠（`.resbody`）だけを動かす。
 *
 * すでに見えているときは動かさない。同じ画面の中で次の一致へ進むたびに
 * 位置が飛ぶと、前後の文脈を見失うため。
 *
 * @param el 見せたい要素。null なら何もしない
 */
export function reveal(el: HTMLElement | null) {
  const box = el?.closest<HTMLElement>(".resbody");
  if (!el || !box) return;
  const outer = box.getBoundingClientRect();
  const inner = el.getBoundingClientRect();
  if (inner.top >= outer.top && inner.bottom <= outer.bottom) return;
  // 枠の中央に来るように寄せる。
  box.scrollTop += inner.top - outer.top - (box.clientHeight - inner.height) / 2;
}
