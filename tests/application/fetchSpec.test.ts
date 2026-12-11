import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpecFetch, SPEC_LIMIT } from "../../src/application/fetchSpec";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * 決まったレスポンスを返す fetch に差し替える。
 *
 * @param make 呼ばれるたびにレスポンスを作る関数
 * @returns 差し替えた fetch。呼ばれ方を確かめるのに使う
 */
function stubFetch(make: () => Response | Promise<Response>) {
  const mock = vi.fn(async (_url: URL, _init?: RequestInit) => make());
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("createSpecFetch", () => {
  it("returns the body as text", async () => {
    const mock = stubFetch(() => new Response('{"openapi":"3.0.0"}', { status: 200 }));
    const outcome = await createSpecFetch("http://localhost", ":8000/openapi.json").promise;
    expect(outcome).toEqual({ ok: true, text: '{"openapi":"3.0.0"}' });
    expect(String(mock.mock.calls[0][0])).toBe("http://localhost:8000/openapi.json");
  });

  it("asks for JSON, sends no cookies and skips the cache", async () => {
    const mock = stubFetch(() => new Response("{}", { status: 200 }));
    await createSpecFetch("http://localhost", ":8000/openapi.json").promise;
    const init = mock.mock.calls[0][1];
    expect(init?.headers).toEqual({ Accept: "application/json" });
    expect(init?.credentials).toBe("omit");
    expect(init?.cache).toBe("no-store");
    expect(init?.method).toBeUndefined();
  });

  it("keeps multibyte characters whole across chunks", async () => {
    const bytes = new TextEncoder().encode('{"title":"日本語"}');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // 「日」の途中で切る。
        controller.enqueue(bytes.slice(0, 11));
        controller.enqueue(bytes.slice(11));
        controller.close();
      },
    });
    stubFetch(() => new Response(body, { status: 200 }));
    const outcome = await createSpecFetch("http://localhost", ":8000/openapi.json").promise;
    expect(outcome).toEqual({ ok: true, text: '{"title":"日本語"}' });
  });

  it("does not send anything when the location is empty", async () => {
    const mock = stubFetch(() => new Response("{}"));
    const outcome = await createSpecFetch("http://localhost", "  ").promise;
    expect(outcome.ok).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it("never reaches another host, whatever the location says", async () => {
    const mock = stubFetch(() => new Response("{}"));
    const paths = [
      ":80@evil.com/openapi.json",
      ":3000@evil.com",
      "@evil.com",
      "//evil.com/openapi.json",
      "\\\\evil.com",
      ".evil.com/openapi.json",
      ":3000/../../evil.com",
      ":80\t@evil.com",
    ];
    for (const path of paths) await createSpecFetch("http://localhost", path).promise;
    // 弾かれて送られないか、送られても宛先は localhost のまま。どちらでもよい。
    for (const [url] of mock.mock.calls) expect(new URL(String(url)).hostname).toBe("localhost");
    const refused = await createSpecFetch("http://localhost", ":80@evil.com/openapi.json").promise;
    expect(refused).toEqual({ ok: false, message: "Only localhost and 127.0.0.1 are allowed." });
  });

  it("reports the status when the server does not answer 2xx", async () => {
    stubFetch(() => new Response("nope", { status: 404, statusText: "Not Found" }));
    const outcome = await createSpecFetch("http://localhost", ":8000/missing.json").promise;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("404 Not Found");
  });

  it("reports a connection failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const outcome = await createSpecFetch("http://localhost", ":9/openapi.json").promise;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("Could not connect");
  });

  it("mentions the certificate for https", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const outcome = await createSpecFetch("https://localhost", ":8443/openapi.json").promise;
    if (!outcome.ok) expect(outcome.message).toContain("certificate");
  });

  it("stops reading once the body passes the limit", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        controller.enqueue(chunk);
      },
    });
    stubFetch(() => new Response(body, { status: 200 }));
    const outcome = await createSpecFetch("http://localhost", ":8000/huge.json").promise;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("larger than 5 MB");
    // 上限を超えた所で止まり、流れてくる分を際限なく読まない。
    expect(sent).toBeLessThanOrEqual(SPEC_LIMIT / chunk.byteLength + 3);
  });

  it("times out when no data arrives", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        // 閉じない。止まった応答の再現。
      },
    });
    stubFetch(() => new Response(body, { status: 200 }));
    const outcome = await createSpecFetch("http://localhost", ":8000/stall", 30).promise;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("Timed out");
  });

  it("can be cancelled", async () => {
    const body = new ReadableStream<Uint8Array>({ start() {} });
    stubFetch(() => new Response(body, { status: 200 }));
    const { promise, cancel } = createSpecFetch("http://localhost", ":8000/stall");
    setTimeout(cancel, 10);
    const outcome = await promise;
    expect(outcome).toEqual({ ok: false, message: "Cancelled." });
  });
});
