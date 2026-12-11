import { buildUrl } from "../domain/url";
import { readChunk, TIMEOUT_MS } from "./sendRequest";

/**
 * 読み込む仕様の大きさの上限（バイト数）。
 *
 * 送信側の {@link RESPONSE_LIMIT}（1MB）より大きくしてある。あちらは切っても途中まで
 * 見せられるが、仕様は JSON として最後まで読めないと使えない。エンドポイントの多い
 * API では仕様が 1MB を超えることがあるので、そこで切ると何も出せなくなる。
 *
 * 上限そのものを置くのは、場所の入力を間違えて終わらない応答や巨大なファイルを
 * 指したときに、読み続けてパネルを固めないため。
 */
export const SPEC_LIMIT = 5 * 1024 * 1024;

/** 仕様の取得結果。失敗も例外ではなくこの型で返す。`message` は画面にそのまま出す。 */
export type SpecOutcome = { ok: true; text: string } | { ok: false; message: string };

/**
 * OpenAPI の仕様を取りに行き、本文を文字列で返す。解釈は呼び出し側で行う。
 *
 * 送信と同じく {@link buildUrl} を通すので、取りに行ける先は localhost と 127.0.0.1 だけ。
 * Cookie は付けない。仕様は認証なしで出しているのが普通で、付ける理由が無いため。
 *
 * 通常の送信（{@link createSend}）を使い回さないのは、あちらが 1MB で本文を切ることと、
 * 履歴に残すための情報まで組み立てることが、仕様の取得には合わないため。
 *
 * @param origin `ORIGINS` のいずれか
 * @param path 仕様の場所。`:8000/openapi.json` のようにポートを含むパス
 * @param timeoutMs 無通信の上限。省略時は送信と同じ {@link TIMEOUT_MS}
 * @returns `promise` は必ず解決する（reject しない）。`cancel` で途中の取得を打ち切れる
 */
export function createSpecFetch(
  origin: string,
  path: string,
  timeoutMs: number = TIMEOUT_MS,
): { promise: Promise<SpecOutcome>; cancel: () => void } {
  const controller = new AbortController();
  return {
    promise: run(origin, path, controller, timeoutMs),
    cancel: () => controller.abort("cancel"),
  };
}

/**
 * 実際の取得処理。
 *
 * @param origin `ORIGINS` のいずれか
 * @param path 仕様の場所
 * @param controller タイムアウトと中断の両方に使う。理由の文字列で区別する
 * @param timeoutMs 無通信の上限（ミリ秒）
 * @returns 成功なら本文、失敗なら画面に出す文言
 */
async function run(
  origin: string,
  path: string,
  controller: AbortController,
  timeoutMs: number,
): Promise<SpecOutcome> {
  if (path.trim() === "") {
    return { ok: false, message: "Enter where the spec is, for example :8000/openapi.json." };
  }
  let url: URL;
  try {
    url = buildUrl(origin, path);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Invalid URL." };
  }

  // 無通信タイマー。何か届くたびに張り直す。
  let timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  };

  try {
    const response = await fetch(url, {
      // YAML と JSON の両方を出せるサーバーに、JSON のほうを選ばせる。
      headers: { Accept: "application/json" },
      signal: controller.signal,
      // サーバーを直して読み込み直したのに古い仕様が出る、という事故を防ぐ。
      cache: "no-store",
      credentials: "omit",
    });
    touch();
    if (!response.ok) {
      return {
        ok: false,
        message: `The server answered ${response.status}${response.statusText ? ` ${response.statusText}` : ""}. Check the location of the spec.`,
      };
    }

    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    const reader = response.body?.getReader();
    if (reader) {
      while (true) {
        const { done, value } = await readChunk(reader, controller.signal);
        if (done) break;
        touch();
        size += value.byteLength;
        if (size > SPEC_LIMIT) {
          // 残りを読まずに接続を閉じる。
          controller.abort("cancel");
          return {
            ok: false,
            message: `The spec is larger than ${SPEC_LIMIT / (1024 * 1024)} MB.`,
          };
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
    return { ok: true, text };
  } catch {
    if (controller.signal.aborted) {
      return controller.signal.reason === "timeout"
        ? { ok: false, message: `Timed out: no data for ${timeoutMs / 1000}s.` }
        : { ok: false, message: "Cancelled." };
    }
    return {
      ok: false,
      message:
        url.protocol === "https:"
          ? "Could not connect. Is your server running on that port? For https, Chrome must also trust the certificate."
          : "Could not connect. Is your server running on that port?",
    };
  } finally {
    clearTimeout(timer);
  }
}
