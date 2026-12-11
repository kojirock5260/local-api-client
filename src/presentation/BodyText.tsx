import { useEffect, useRef, useState } from "preact/hooks";
import { previewRange } from "../domain/preview";
import { splitByMatches, type TextMatches } from "../domain/search";
import { reveal } from "./reveal";

/** 本文の検索の状態。{@link BodyText} が印を付けるのに使う。 */
export type TextFind = {
  /** 本文の全体から見つかった一致。 */
  matches: TextMatches;
  /** いま選ばれている一致の番号。 */
  current: number;
  /** 検索語が変わるか、次へ・前へが押されるたびに増える値。同じ一致でも見える位置へ戻すために使う。 */
  seq: number;
};

/** {@link BodyText} に渡す値。 */
type Props = {
  /** 表示する本文。 */
  text: string;
  /** false なら Show all を出さない。受信中のように、まだ増えていく本文に使う。 */
  expandable?: boolean;
  /** 検索中なら渡す。一致に印を付け、選ばれている一致が出る範囲へ切り替える。 */
  find?: TextFind | null;
};

/**
 * レスポンス本文のテキスト表示。
 *
 * 最初は先頭の一部だけを DOM に出す（{@link previewRange} を参照）。
 * 全部見たいときは Show all で描画する。重くなるかどうかをユーザーが選べる。
 *
 * 検索で選ばれた一致が出していない所にあるときは、そこを含む範囲に切り替える。
 * 全部を描画しなくても、本文のどこにある一致にも辿り着けるようにするため。
 *
 * 別のレスポンスに変わったときに一部表示へ戻すのは、親が key を変えて作り直すことで行う。
 *
 * @returns pre と、切ってあるときだけその旨の一行
 */
export default function BodyText({ text, expandable = true, find = null }: Props) {
  const [all, setAll] = useState(false);
  const currentRef = useRef<HTMLElement>(null);

  const hasMatches = find !== null && find.matches.starts.length > 0;
  // 親が件数に合わせて丸めて渡すが、範囲の計算が壊れないよう、ここでも外れた番号は受けない。
  const current = hasMatches ? Math.min(find.current, find.matches.starts.length - 1) : 0;
  const focus = hasMatches
    ? {
        start: find.matches.starts[current],
        end: find.matches.starts[current] + find.matches.length,
      }
    : null;
  const { from, to } = all ? { from: 0, to: text.length } : previewRange(text.length, focus);
  const hidden = text.length - (to - from);

  // 選ばれている一致を、枠の見えている所まで持ってくる。
  // 範囲が切り替わった直後は印が作り直されているので、from も見張る。
  useEffect(() => {
    if (hasMatches) reveal(currentRef.current);
  }, [hasMatches, current, find?.seq, from]);

  return (
    <>
      <pre className="resbody mono">
        {hasMatches
          ? splitByMatches(text, from, to, find.matches).map((p, i) =>
              p.match === null ? (
                p.text
              ) : (
                <mark
                  // 断片の並びは描画のたびに作り直すので、位置をそのまま目印にする。
                  key={i}
                  ref={p.match === current ? currentRef : undefined}
                  className={p.match === current ? "hit current" : "hit"}
                >
                  {p.text}
                </mark>
              ),
            )
          : text.slice(from, to)}
      </pre>
      {hidden > 0 && (
        <div className="previewfoot">
          <span className="note">
            {from === 0
              ? `Showing ${to.toLocaleString()} of ${text.length.toLocaleString()} characters`
              : `Showing characters ${(from + 1).toLocaleString()}–${to.toLocaleString()} of ${text.length.toLocaleString()}`}
            {expandable ? ". Copy and Download use the whole body." : " while receiving."}
          </span>
          {expandable && (
            <>
              <div className="spacer" />
              <button
                type="button"
                className="ghost add"
                onClick={() => setAll(true)}
                title="Render the whole body. Very large bodies can take a moment."
              >
                Show all
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
