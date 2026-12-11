import { useState } from "preact/hooks";
import { AutoFocusInput } from "./AutoFocus";

/** {@link VarPickDialog} に渡す値。 */
type Props = {
  /** 名前欄の初期値。レスポンスのキー名を渡す。見当が付かなければ空文字 */
  name: string;
  /** 変数に入れる値。ここでは編集させない */
  value: string;
  /** すでに使われている名前。上書きになることを知らせるために使う */
  names: string[];
  onCancel: () => void;
  onApply: (name: string) => void;
};

/** 値の見本として出す長さ。トークンは長いので、頭だけ見せれば足りる。 */
const PREVIEW = 80;

/**
 * レスポンスの値を変数に入れるときに、名前を決めるダイアログ。
 *
 * 値はレスポンスから選んだものをそのまま使うので、ここで決めるのは名前だけ。
 * 同じ名前の変数があれば値を差し替えることになるので、ボタンの文言を変えて知らせる。
 *
 * Enter で確定、Escape で取り消し。
 *
 * @returns 画面を覆うオーバーレイとダイアログ。閉じる判断は親が持つ
 */
export default function VarPickDialog({ name, value, names, onCancel, onApply }: Props) {
  const [text, setText] = useState(name);

  const trimmed = text.trim();
  // 波括弧を含む名前は `{{name}}` と書いても拾えないので、受け付けない。
  const ready = trimmed !== "" && !/[{}]/.test(trimmed);
  const exists = names.includes(trimmed);

  /** 名前を親に渡す。使えない名前なら何もしない（ボタンも無効にしてある）。 */
  function confirm() {
    if (ready) onApply(trimmed);
  }

  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-label="Save as variable">
        <div className="dialogtitle">Save as variable</div>

        <label className="field" htmlFor="var-name">
          <span className="fieldlabel">Name</span>
          <AutoFocusInput
            id="var-name"
            className="mono"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") confirm();
              if (e.key === "Escape") onCancel();
            }}
            placeholder="token"
            spellcheck={false}
          />
        </label>

        <div className="field">
          <span className="fieldlabel">Value</span>
          <span className="mono varvalue">
            {value.length > PREVIEW ? `${value.slice(0, PREVIEW)}…` : value}
          </span>
        </div>

        <span className="note">
          {exists
            ? `{{${trimmed}}} already exists. Its value will be replaced.`
            : `Use it as {{${trimmed === "" ? "name" : trimmed}}} in the path, headers or body.`}
        </span>

        <div className="dialogfoot">
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="send" onClick={confirm} disabled={!ready}>
            {exists ? "Update" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
