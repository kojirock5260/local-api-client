import { useEffect } from "preact/hooks";
import { type HeaderRow, newHeader } from "../domain/request";

/** {@link VarsDialog} に渡す値。 */
type Props = {
  vars: HeaderRow[];
  onChange: (next: HeaderRow[]) => void;
  onClose: () => void;
};

/**
 * 変数の一覧を編集するダイアログ。
 *
 * 変数はどのリクエストからも使う共通の値なので、リクエストのタブには置かず、
 * タイトルバーから開く別枠にしてある。
 *
 * 入力はその場で反映する。取り消しは用意していない。リクエストの編集と同じ扱いで、
 * 確定の操作を挟むほどの内容ではないと判断している。閉じるのは Done か Escape。
 *
 * @returns 画面を覆うオーバーレイとダイアログ。閉じる判断は親が持つ
 */
export default function VarsDialog({ vars, onChange, onClose }: Props) {
  // 開いた直後はフォーカスがダイアログの外（開いたボタン）に残っている。
  // ダイアログの中のキー操作だけを見ていると Escape が届かないので、文書全体で拾う。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  /**
   * 行を 1 つ書き換える。
   *
   * @param id 書き換える行の id
   * @param p 変えたい項目だけを持つオブジェクト
   */
  function update(id: string, p: Partial<HeaderRow>) {
    onChange(vars.map((v) => (v.id === id ? { ...v, ...p } : v)));
  }

  /**
   * 行を 1 つ消す。最後の 1 行だけは消さずに空行へ戻す。ヘッダーの一覧と同じ扱い。
   *
   * @param id 消す行の id
   */
  function remove(id: string) {
    onChange(vars.length > 1 ? vars.filter((v) => v.id !== id) : [newHeader()]);
  }

  return (
    <div className="overlay">
      <div className="dialog wide" role="dialog" aria-label="Variables">
        <div className="dialogtitle">Variables</div>

        <div className="headers">
          {vars.map((v) => (
            <div className="hrow" key={v.id}>
              <input
                type="checkbox"
                checked={v.enabled}
                onChange={(e) => update(v.id, { enabled: e.currentTarget.checked })}
                aria-label="Enable variable"
              />
              <input
                className="mono"
                value={v.key}
                onInput={(e) => update(v.id, { key: e.currentTarget.value })}
                placeholder="token"
                aria-label="Name"
                spellcheck={false}
              />
              <input
                className="mono"
                value={v.value}
                onInput={(e) => update(v.id, { value: e.currentTarget.value })}
                placeholder="eyJhbGciOi…"
                aria-label="Value"
                spellcheck={false}
              />
              <button
                type="button"
                className="ghost"
                onClick={() => remove(v.id)}
                aria-label="Remove variable"
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="ghost add"
            onClick={() => onChange([...vars, newHeader()])}
          >
            + Add variable
          </button>
        </div>

        <span className="note">
          Write {"{{name}}"} in the path, headers or body. Kept in this browser only, never in
          exports. If a name repeats, the lowest checked row wins.
        </span>

        <div className="dialogfoot">
          <button type="button" className="send" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
