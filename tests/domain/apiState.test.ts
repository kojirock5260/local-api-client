import { describe, expect, it } from "vitest";
import {
  type ApiState,
  emptyApi,
  filterEndpoints,
  isLoadedLocation,
  normalizeApi,
} from "../../src/domain/apiState";
import type { ApiEndpoint, ApiSpec } from "../../src/domain/openapi";

/**
 * 必要な項目だけ指定して、エンドポイントを作る。
 *
 * @param over 上書きする項目
 * @returns 残りを既定値で埋めたエンドポイント
 */
function endpoint(over: Partial<ApiEndpoint> = {}): ApiEndpoint {
  return {
    method: "GET",
    path: "/users",
    summary: "",
    deprecated: false,
    query: [],
    headers: [],
    body: null,
    ...over,
  };
}

const spec: ApiSpec = {
  title: "Demo",
  version: "1.0.0",
  endpoints: [endpoint()],
  dropped: 0,
};

describe("emptyApi", () => {
  it("starts with no location and nothing loaded", () => {
    expect(emptyApi()).toEqual({ origin: "http://localhost", path: "", loaded: null });
  });
});

describe("normalizeApi", () => {
  it("returns the initial state for missing or malformed values", () => {
    for (const value of [undefined, null, "x", 3, [], {}]) {
      expect(normalizeApi(value)).toEqual(emptyApi());
    }
  });

  it("keeps a valid state as it is", () => {
    const state: ApiState = {
      origin: "http://127.0.0.1",
      path: ":8000/openapi.json",
      loaded: { origin: "http://127.0.0.1", path: ":8000/openapi.json", at: 123, spec },
    };
    expect(normalizeApi(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it("falls back to the first origin when the stored one is not allowed", () => {
    const state = normalizeApi({ origin: "http://evil.com", path: ":8000/x" });
    expect(state.origin).toBe("http://localhost");
    expect(state.path).toBe(":8000/x");
  });

  it("drops what was loaded when its origin is not allowed", () => {
    const state = normalizeApi({
      origin: "http://localhost",
      path: ":8000/x",
      loaded: { origin: "http://evil.com", path: ":8000/x", at: 1, spec },
    });
    expect(state.loaded).toBeNull();
  });

  it("drops what was loaded when the spec is malformed, keeping the location", () => {
    for (const bad of [null, {}, { endpoints: "x" }, { ...spec, endpoints: [{ method: 1 }] }]) {
      const state = normalizeApi({
        origin: "http://localhost",
        path: ":8000/openapi.json",
        loaded: { origin: "http://localhost", path: ":8000/openapi.json", at: 1, spec: bad },
      });
      expect(state.loaded).toBeNull();
      expect(state.path).toBe(":8000/openapi.json");
    }
  });

  it("drops what was loaded when its place or time is missing", () => {
    expect(
      normalizeApi({ loaded: { origin: "http://localhost", path: 1, at: 1, spec } }).loaded,
    ).toBeNull();
    expect(
      normalizeApi({ loaded: { origin: "http://localhost", path: ":8000/x", spec } }).loaded,
    ).toBeNull();
  });
});

describe("isLoadedLocation", () => {
  const loaded = { origin: "http://localhost", path: ":8000/openapi.json", at: 1, spec };

  it("is false before anything is loaded", () => {
    expect(
      isLoadedLocation({ origin: "http://localhost", path: ":8000/openapi.json", loaded: null }),
    ).toBe(false);
  });

  it("is true when the fields still point at what was loaded", () => {
    expect(
      isLoadedLocation({ origin: "http://localhost", path: " :8000/openapi.json ", loaded }),
    ).toBe(true);
  });

  it("is false once the path or the origin is edited", () => {
    expect(
      isLoadedLocation({ origin: "http://localhost", path: ":8001/openapi.json", loaded }),
    ).toBe(false);
    expect(
      isLoadedLocation({ origin: "http://127.0.0.1", path: ":8000/openapi.json", loaded }),
    ).toBe(false);
  });
});

describe("filterEndpoints", () => {
  const list = [
    endpoint({ method: "GET", path: "/users", summary: "List users", tag: "users" }),
    endpoint({ method: "POST", path: "/users", summary: "Create a user", tag: "users" }),
    endpoint({ method: "GET", path: "/orders/{id}", summary: "One order", tag: "orders" }),
    endpoint({ method: "DELETE", path: "/sessions", summary: "" }),
  ];

  it("returns everything for an empty or blank filter", () => {
    expect(filterEndpoints(list, "")).toBe(list);
    expect(filterEndpoints(list, "   ")).toBe(list);
  });

  it("matches the path, the method, the summary and the tag", () => {
    expect(filterEndpoints(list, "orders").map((e) => e.path)).toEqual(["/orders/{id}"]);
    expect(filterEndpoints(list, "delete").map((e) => e.path)).toEqual(["/sessions"]);
    expect(filterEndpoints(list, "create").map((e) => e.method)).toEqual(["POST"]);
    expect(filterEndpoints(list, "users")).toHaveLength(2);
  });

  it("ignores case", () => {
    expect(filterEndpoints(list, "LIST USERS")).toHaveLength(1);
    expect(filterEndpoints(list, "get")).toHaveLength(2);
  });

  it("requires every word", () => {
    expect(filterEndpoints(list, "get users").map((e) => e.summary)).toEqual(["List users"]);
    expect(filterEndpoints(list, "get sessions")).toEqual([]);
  });

  it("keeps the original order", () => {
    expect(filterEndpoints(list, "s").map((e) => e.path)).toEqual([
      "/users",
      "/users",
      "/orders/{id}",
      "/sessions",
    ]);
  });
});
