import type { Ref } from "preact";

/** {@link FindBar} に渡す値。 */
type Props = {
  /** いまの検索語。 */
  query: string;
  /** 検索語が変わったときに呼ぶ。 */
  onQuery: (query: string) => void;
  /** 一致の件数。 */
  count: number;
  /** 上限に達して数えるのをやめたなら true。件数に「+」を添える。 */
  capped: boolean;
  /** いま選ばれている一致の番号（0 始まり）。 */
  current: number;
  /** 次へ（1）・前へ（-1）が押されたときに呼ぶ。 */
  onStep: (delta: 1 | -1) => void;
  /** 入力欄への参照。親がショートカットでフォーカスを移すために使う。 */
  inputRef: Ref<HTMLInputElement>;
};

/**
 * レスポンス本文の検索欄。
 *
 * ブラウザのページ内検索に任せないのは、サイドパネルの中身を探せないうえ、
 * 探せたとしても画面に出していない部分（長い本文の後ろや、畳んだツリーの中）が
 * 対象にならないため。ここでは受け取った本文の全体から探す。
 *
 * Enter で次へ、Shift+Enter で前へ、Escape で検索語を消す。
 *
 * @returns 入力欄・件数・前後のボタンを並べた行
 */
export default function FindBar({
  query,
  onQuery,
  count,
  capped,
  current,
  onStep,
  inputRef,
}: Props) {
  return (
    <div className="find">
      <input
        ref={inputRef}
        className="findinput"
        type="text"
        value={query}
        onInput={(e) => onQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape" && query !== "") {
            e.preventDefault();
            onQuery("");
          }
        }}
        placeholder="Find in body"
        aria-label="Find in response body"
        spellcheck={false}
      />
      {query !== "" && (
        <span className={count === 0 ? "findcount none" : "findcount"} aria-live="polite">
          {count === 0
            ? "No matches"
            : `${(current + 1).toLocaleString()} / ${count.toLocaleString()}${capped ? "+" : ""}`}
        </span>
      )}
      <button
        type="button"
        className="ghost findstep"
        onClick={() => onStep(-1)}
        disabled={count === 0}
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
      >
        ↑
      </button>
      <button
        type="button"
        className="ghost findstep"
        onClick={() => onStep(1)}
        disabled={count === 0}
        aria-label="Next match"
        title="Next match (Enter)"
      >
        ↓
      </button>
    </div>
  );
}
