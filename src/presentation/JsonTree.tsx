import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { childRange, TREE_CHILDREN_LIMIT } from "../domain/preview";
import { findInText, leafLabel, splitByMatches, type TreeMatch } from "../domain/search";
import { reveal } from "./reveal";

/**
 * 葉の値が選ばれたときに呼ぶ関数。変数に入れる操作のために使う。
 *
 * @param key 選ばれた値のキー名。配列の要素なら添字の文字列、ルートなら null
 * @param value 選ばれた値。文字列・数値・真偽値・null のいずれか
 */
type OnPick = (key: string | null, value: unknown) => void;

/** ツリーの検索の状態。 */
export type TreeFind = {
  /** 検索語。キーと値の中の一致に印を付けるのに使う。 */
  query: string;
  /** いま選ばれている一致。無ければ null。 */
  current: TreeMatch | null;
  /** 検索語が変わるか、次へ・前へが押されるたびに増える値。畳まれた枝を開き直す合図に使う。 */
  seq: number;
};

/**
 * あるノードから見た、選ばれている一致までの残りの道のり。
 * `rest` が空なら、そのノード自身のキーか値が選ばれている。
 */
type Focus = { rest: string[]; on: "key" | "value" };

/**
 * レスポンスの JSON を、折りたためるツリーで表示する。
 *
 * 外部ライブラリは使わない。この拡張の売りは依存の少なさなので、
 * 表示のためだけに third-party のコードを持ち込まない方針。
 *
 * @param value {@link tryParseJson} が返した値。パース済みであることが前提
 * @param onPick 渡すと、葉の行に「変数に入れる」ボタンが付く。省略すれば付かない
 * @param find 検索中なら渡す。一致に印を付け、選ばれている一致までの枝を開く
 * @returns ルートだけを開いた状態のツリー
 */
export default function JsonTree({
  value,
  onPick,
  find,
}: {
  value: unknown;
  onPick?: OnPick;
  find?: TreeFind | null;
}) {
  return (
    <div className="jtree mono">
      <Node
        k={null}
        value={value}
        depth={0}
        onPick={onPick}
        indexed={false}
        query={find?.query ?? ""}
        seq={find?.seq ?? 0}
        focus={find?.current ? { rest: find.current.path, on: find.current.on } : null}
      />
    </div>
  );
}

/**
 * ツリーの 1 ノード。オブジェクトと配列なら子を持ち、それ以外は葉として表示する。
 *
 * 開閉の状態は各ノードが自分で持つ。親がまとめて管理すると、
 * 深い階層のためにパスの一覧を持ち回ることになって重くなる。
 * 検索で選ばれた一致までの道のりだけは上から渡し、その道の上にあるノードが自分で開く。
 *
 * @param k このノードのキー名。ルートだけ null（キーを表示しない）
 * @param value このノードが表す値
 * @param depth ルートを 0 とした深さ。最初から開いておくかの判定に使う
 * @param onPick 葉の値が選ばれたときに呼ぶ関数。子にもそのまま渡す
 * @param indexed 親が配列なら true。添字は検索の対象ではないので、印を付けない
 * @param query 検索語。検索していなければ空文字
 * @param seq 検索が動くたびに増える値。子にもそのまま渡す
 * @param focus 選ばれている一致がこのノードかその下にあるときだけ渡る。それ以外は null
 * @returns オブジェクトと配列なら開閉できる行、それ以外は 1 行の葉
 */
function Node({
  k,
  value,
  depth,
  onPick,
  indexed,
  query,
  seq,
  focus,
}: {
  k: string | null;
  value: unknown;
  depth: number;
  onPick?: OnPick;
  indexed: boolean;
  query: string;
  seq: number;
  focus: Focus | null;
}) {
  const isObj = value !== null && typeof value === "object";
  const isArr = Array.isArray(value);

  // 配列も添字をキーにして、オブジェクトと同じ形で扱う。
  const entries: [string, unknown][] = !isObj
    ? []
    : isArr
      ? (value as unknown[]).map((v, i) => [String(i), v])
      : Object.entries(value as Record<string, unknown>);

  // 選ばれている一致がこのノードの下にあるなら、そこへ向かう子の位置。無ければ -1。
  const towards =
    focus !== null && focus.rest.length > 0
      ? isArr
        ? Number(focus.rest[0])
        : entries.findIndex(([kk]) => kk === focus.rest[0])
      : -1;

  // 最初に開いておくのはルートだけ。全部開くとレスポンスが大きいとき画面が埋まる。
  // 検索で選ばれた一致へ向かう途中のノードは、作られた時点で開いておく。
  const [open, setOpen] = useState(depth < 1 || towards >= 0);

  // 一度に出す子の範囲。要素が数万ある配列で子を全部作ると固まるので、
  // 上限まで出して、残りは Show more で足していく。
  // 始まりも持つのは、検索で遠くの子へ飛ぶときに、手前を全部作らずに済ませるため。
  const [range, setRange] = useState(() => childRange(towards));

  // すでに画面にあるノードは、検索が動いたときに開き直し、範囲も合わせ直す。
  // 描画の途中ではなくここでやるのは、ユーザーが自分で畳んだ枝を、
  // 検索が動いていないのに勝手に開き直さないため。
  useLayoutEffect(() => {
    if (towards < 0) return;
    setOpen(true);
    setRange((r) => (towards >= r.from && towards < r.to ? r : childRange(towards)));
  }, [towards, seq]);

  const onKey = focus !== null && focus.rest.length === 0 && focus.on === "key";
  const label = k !== null && (
    <span className="jkey">
      {indexed ? k : <Marked text={k} query={query} current={onKey} seq={seq} />}:{" "}
    </span>
  );

  if (!isObj) {
    const onValue = focus !== null && focus.rest.length === 0 && focus.on === "value";
    return (
      <div className="jleaf">
        {label}
        <Leaf v={value} query={query} current={onValue} seq={seq} />
        {onPick && (
          <button
            type="button"
            className="ghost jpick"
            onClick={() => onPick(k, value)}
            title="Save this value as a variable"
          >
            → var
          </button>
        )}
      </div>
    );
  }

  // 閉じているときに中身を推し量るための要約。
  // 配列は件数、オブジェクトは先頭 3 つのキー名を出す。
  const preview = isArr
    ? `${entries.length} item${entries.length === 1 ? "" : "s"}`
    : entries
        .slice(0, 3)
        .map(([kk]) => kk)
        .join(", ") + (entries.length > 3 ? ", …" : "");

  return (
    <div className="jnode">
      <button
        type="button"
        className="jrow"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span className={open ? "jarr jopen" : "jarr"}>▶</span>
        {label}
        <span>{isArr ? "[" : "{"}</span>
        {/* 閉じているときだけ、要約と閉じ括弧を同じ行に収める。 */}
        {!open && (
          <>
            <span className="jprev"> {preview} </span>
            <span>{isArr ? "]" : "}"}</span>
          </>
        )}
      </button>
      {open && (
        <div className="jkids">
          {range.from > 0 && (
            <button
              type="button"
              className="ghost add jmore"
              onClick={() =>
                setRange((r) => ({ from: Math.max(0, r.from - TREE_CHILDREN_LIMIT), to: r.to }))
              }
            >
              Show earlier · {range.from.toLocaleString()} hidden
            </button>
          )}
          {entries.slice(range.from, range.to).map(([kk, vv], i) => (
            <Node
              key={kk}
              k={kk}
              value={vv}
              depth={depth + 1}
              onPick={onPick}
              indexed={isArr}
              query={query}
              seq={seq}
              focus={
                focus !== null && range.from + i === towards
                  ? { rest: focus.rest.slice(1), on: focus.on }
                  : null
              }
            />
          ))}
          {entries.length > range.to && (
            <button
              type="button"
              className="ghost add jmore"
              onClick={() => setRange((r) => ({ from: r.from, to: r.to + TREE_CHILDREN_LIMIT }))}
            >
              Show more · {(entries.length - range.to).toLocaleString()} hidden
            </button>
          )}
          <div className="jbracket">{isArr ? "]" : "}"}</div>
        </div>
      )}
    </div>
  );
}

/**
 * 値そのものの表示。型ごとにクラスを分けて色を変える。
 * 文字列だけは、JSON での見た目に合わせて引用符を添える。
 *
 * @param v 表示する値。オブジェクトと配列は {@link Node} 側で処理されるので渡らない
 * @param query 検索語。検索していなければ空文字
 * @param current この値が、検索で選ばれている一致なら true
 * @param seq 検索が動くたびに増える値
 * @returns 型に応じたクラスを付けた `span`
 */
function Leaf({
  v,
  query,
  current,
  seq,
}: {
  v: unknown;
  query: string;
  current: boolean;
  seq: number;
}) {
  const text = <Marked text={leafLabel(v)} query={query} current={current} seq={seq} />;
  if (typeof v === "string") return <span className="jstr">"{text}"</span>;
  if (typeof v === "number") return <span className="jnum">{text}</span>;
  // 残るのは真偽値と null。どちらも同じ見た目にする。
  return <span className="jlit">{text}</span>;
}

/**
 * 文字列を、検索語に一致する所へ印を付けて出す。検索していなければそのまま出す。
 *
 * @param text 出す文字列
 * @param query 検索語。空文字なら印を付けない
 * @param current この文字列が、検索で選ばれている一致なら true。印の色を変える
 * @param seq 検索が動くたびに増える値
 * @returns 印を挟んだ文字列
 */
function Marked({
  text,
  query,
  current,
  seq,
}: {
  text: string;
  query: string;
  current: boolean;
  seq: number;
}) {
  // 検索していないときは、フックを持つ部品を挟まない。葉は数が多いので、その分だけ重くなる。
  if (query === "") return <>{text}</>;
  return <MarkedHits text={text} query={query} current={current} seq={seq} />;
}

/**
 * {@link Marked} の、検索しているときの中身。
 * 選ばれている一致になったら、枠の見えている所まで自分を持ってくる。
 *
 * @param text 出す文字列
 * @param query 検索語
 * @param current この文字列が、検索で選ばれている一致なら true
 * @param seq 検索が動くたびに増える値。同じ一致でも見える位置へ戻す合図に使う
 * @returns 印を挟んだ文字列
 */
function MarkedHits({
  text,
  query,
  current,
  seq,
}: {
  text: string;
  query: string;
  current: boolean;
  seq: number;
}) {
  const firstRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (current) reveal(firstRef.current);
  }, [current, seq]);

  const parts = splitByMatches(text, 0, text.length, findInText(text, query));
  return (
    <>
      {parts.map((p, i) =>
        p.match === null ? (
          p.text
        ) : (
          <mark
            // 断片の並びは描画のたびに作り直すので、位置をそのまま目印にする。
            key={i}
            ref={p.match === 0 ? firstRef : undefined}
            className={current ? "hit current" : "hit"}
          >
            {p.text}
          </mark>
        ),
      )}
    </>
  );
}
