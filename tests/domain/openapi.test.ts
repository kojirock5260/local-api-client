import { describe, expect, it } from "vitest";
import {
  type ApiEndpoint,
  BODY_SAMPLE_LIMIT,
  BODY_TOTAL_LIMIT,
  ENDPOINT_LIMIT,
  endpointToDraft,
  groupEndpoints,
  parseSpec,
  restoreSpec,
  specPort,
} from "../../src/domain/openapi";
import { reconcileParams } from "../../src/domain/params";
import { type HeaderRow, ORIGINS } from "../../src/domain/request";
import { buildUrl } from "../../src/domain/url";

type Doc = Record<string, unknown>;

/** OpenAPI 3 の仕様を、最小限の枠に包んで JSON にする。 */
const v3 = (paths: Doc, extra: Doc = {}): string =>
  JSON.stringify({ openapi: "3.0.3", info: { title: "Demo", version: "1.0.0" }, paths, ...extra });

/** Swagger 2.0 の仕様を、最小限の枠に包んで JSON にする。 */
const v2 = (paths: Doc, extra: Doc = {}): string =>
  JSON.stringify({ swagger: "2.0", info: { title: "Demo", version: "1.0.0" }, paths, ...extra });

/** 操作が 1 つだけの仕様から、そのエンドポイントを取り出す。 */
const only = (text: string): ApiEndpoint => {
  const { endpoints } = parseSpec(text);
  expect(endpoints).toHaveLength(1);
  return endpoints[0];
};

/** JSON ボディの雛形を、文字列ではなく値として取り出す。 */
const jsonOf = (ep: ApiEndpoint): unknown => {
  if (ep.body?.kind !== "json") throw new Error(`expected a json body, got ${ep.body?.kind}`);
  return JSON.parse(ep.body.text);
};

/** `POST /x` の JSON ボディがこのスキーマだったときの雛形。 */
const sampleOf = (schema: Doc, extra: Doc = {}): unknown =>
  jsonOf(
    only(
      v3(
        { "/x": { post: { requestBody: { content: { "application/json": { schema } } } } } },
        extra,
      ),
    ),
  );

/** 行を、id を除いて比べやすい形にする。 */
const rows = (list: HeaderRow[]): [boolean, string, string][] =>
  list.map((r) => [r.enabled, r.key, r.value]);

/** テスト用のエンドポイント。変えたい項目だけ渡す。 */
const ep = (over: Partial<ApiEndpoint> = {}): ApiEndpoint => ({
  method: "GET",
  path: "/users",
  summary: "",
  deprecated: false,
  query: [],
  headers: [],
  body: null,
  ...over,
});

describe("parseSpec: rejecting input", () => {
  it("rejects empty text", () => {
    expect(() => parseSpec("  \n")).toThrow("empty");
  });

  it("names an HTML page, which is what the Swagger UI location returns", () => {
    expect(() => parseSpec("<!DOCTYPE html><html></html>")).toThrow("HTML page");
  });

  it("names YAML and asks for the JSON version", () => {
    expect(() => parseSpec("openapi: 3.0.3\ninfo:\n  title: Demo\n")).toThrow("YAML");
    expect(() => parseSpec("---\nswagger: '2.0'\n")).toThrow("JSON version");
  });

  it("rejects broken JSON", () => {
    expect(() => parseSpec('{"openapi": ')).toThrow("not valid JSON");
  });

  it("rejects JSON that is not a spec", () => {
    for (const text of ["[]", "42", "null", '{"paths":{}}']) {
      expect(() => parseSpec(text)).toThrow("not an OpenAPI document");
    }
  });

  it("rejects a spec without paths", () => {
    expect(() => parseSpec('{"openapi":"3.1.0","info":{}}')).toThrow('no "paths"');
    expect(() => parseSpec('{"swagger":"2.0","paths":[]}')).toThrow('no "paths"');
  });

  it("accepts a byte order mark and a spec with no endpoints", () => {
    const spec = parseSpec(`﻿${v3({})}`);
    expect(spec.endpoints).toEqual([]);
    expect(spec.dropped).toBe(0);
  });
});

describe("parseSpec: endpoints", () => {
  it("reads title, version and endpoints in the order they are written", () => {
    const spec = parseSpec(
      v3({
        "/users": { post: { summary: "Create" }, get: { summary: "List" } },
        "/health": { get: {} },
      }),
    );
    expect(spec.title).toBe("Demo");
    expect(spec.version).toBe("1.0.0");
    expect(spec.dropped).toBe(0);
    expect(spec.endpoints.map((e) => `${e.method} ${e.path} ${e.summary}`)).toEqual([
      "POST /users Create",
      "GET /users List",
      "GET /health ",
    ]);
  });

  it("survives a missing info block", () => {
    const spec = parseSpec(JSON.stringify({ openapi: "3.1.0", paths: { "/a": { get: {} } } }));
    expect(spec.title).toBe("");
    expect(spec.version).toBe("");
    expect(spec.endpoints).toHaveLength(1);
  });

  it("skips methods it cannot send and keys that are not methods", () => {
    const spec = parseSpec(
      v3({
        "/a": {
          summary: "shared",
          parameters: [],
          "x-internal": { get: {} },
          trace: {},
          get: "not an operation",
          delete: {},
        },
      }),
    );
    expect(spec.endpoints.map((e) => e.method)).toEqual(["DELETE"]);
    expect(spec.dropped).toBe(0);
  });

  it("falls back to the first line of the description", () => {
    const e = only(v3({ "/a": { get: { description: "\n  First line.\n\nMore detail." } } }));
    expect(e.summary).toBe("First line.");
  });

  it("keeps the first tag and the deprecated flag", () => {
    const spec = parseSpec(
      v3({
        "/a": { get: { tags: ["users", "admin"], deprecated: true } },
        "/b": { get: { tags: [] } },
      }),
    );
    expect(spec.endpoints[0].tag).toBe("users");
    expect(spec.endpoints[0].deprecated).toBe(true);
    expect("tag" in spec.endpoints[1]).toBe(false);
    expect(spec.endpoints[1].deprecated).toBe(false);
  });

  it("drops paths that do not start with a slash or that carry a query or fragment", () => {
    const spec = parseSpec(
      v3({
        users: { get: {}, post: {} },
        "@evil.com": { get: {} },
        "/a?b=1": { get: {} },
        "/a#top": { get: {} },
        "/ok": { get: {} },
      }),
    );
    expect(spec.endpoints.map((e) => e.path)).toEqual(["/ok"]);
    expect(spec.dropped).toBe(5);
  });

  it("caps the list and counts the rest", () => {
    const paths: Doc = {};
    for (let i = 0; i < ENDPOINT_LIMIT + 3; i++) paths[`/p${i}`] = { get: {} };
    const spec = parseSpec(v3(paths));
    expect(spec.endpoints).toHaveLength(ENDPOINT_LIMIT);
    expect(spec.dropped).toBe(3);
  });

  it("follows a $ref on a path item", () => {
    const e = only(
      v3(
        { "/a": { $ref: "#/components/pathItems/A" } },
        {
          components: { pathItems: { A: { get: { summary: "Shared" } } } },
        },
      ),
    );
    expect(e.summary).toBe("Shared");
  });

  it("ignores references that point outside the document", () => {
    const spec = parseSpec(
      v3({
        "/a": { $ref: "./other.json#/paths/a" },
        "/b": { get: { parameters: [{ $ref: "https://example.com/p.json" }] } },
      }),
    );
    expect(spec.endpoints.map((e) => e.path)).toEqual(["/b"]);
    expect(spec.endpoints[0].query).toEqual([]);
  });

  it("returns plain data that survives JSON", () => {
    const spec = parseSpec(
      v3({
        "/a": {
          post: {
            tags: ["t"],
            parameters: [{ name: "q", in: "query" }],
            requestBody: { content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      }),
    );
    expect(JSON.parse(JSON.stringify(spec))).toEqual(spec);
  });
});

describe("parseSpec: base path", () => {
  const pathOf = (extra: Doc, wrap = v3): string =>
    only(wrap({ "/users": { get: {} } }, extra)).path;

  it("prefixes a relative server url and drops its trailing slash", () => {
    expect(pathOf({ servers: [{ url: "/api/v1/" }] })).toBe("/api/v1/users");
    expect(pathOf({ servers: [{ url: "api" }] })).toBe("/api/users");
  });

  it("keeps only the path of an absolute server url", () => {
    expect(pathOf({ servers: [{ url: "https://api.example.com:9000/v2" }] })).toBe("/v2/users");
    expect(pathOf({ servers: [{ url: "http://localhost:8000" }] })).toBe("/users");
  });

  it("uses only the first server", () => {
    expect(pathOf({ servers: [{ url: "/a" }, { url: "/b" }] })).toBe("/a/users");
  });

  it("fills server variables with their defaults", () => {
    const servers = [
      {
        url: "{scheme}://localhost:{port}/{base}",
        variables: {
          scheme: { default: "http" },
          port: { default: "8000" },
          base: { default: "api" },
        },
      },
    ];
    expect(pathOf({ servers })).toBe("/api/users");
  });

  it("gives up on the base path when a variable has no default", () => {
    expect(pathOf({ servers: [{ url: "/{version}" }] })).toBe("/users");
    expect(pathOf({ servers: [{ url: "/{version}", variables: { version: {} } }] })).toBe("/users");
  });

  it("reads basePath from Swagger 2.0", () => {
    expect(pathOf({ basePath: "/v1" }, v2)).toBe("/v1/users");
    expect(pathOf({ basePath: "/" }, v2)).toBe("/users");
    expect(pathOf({ host: "api.example.com" }, v2)).toBe("/users");
  });

  it("does not take servers into account for Swagger 2.0, nor basePath for OpenAPI 3", () => {
    expect(pathOf({ servers: [{ url: "/api" }] }, v2)).toBe("/users");
    expect(pathOf({ basePath: "/v1" })).toBe("/users");
  });
});

describe("parseSpec: parameters", () => {
  it("splits query and header parameters and leaves path and cookie ones out", () => {
    const e = only(
      v3({
        "/users/{id}": {
          get: {
            parameters: [
              { name: "id", in: "path", required: true },
              { name: "page", in: "query", required: true },
              { name: "q", in: "query" },
              { name: "X-Trace", in: "header", required: true },
              { name: "session", in: "cookie" },
              { name: "  ", in: "query" },
              { in: "query" },
              "junk",
            ],
          },
        },
      }),
    );
    expect(e.query).toEqual([
      { name: "page", value: "", required: true },
      { name: "q", value: "", required: false },
    ]);
    expect(e.headers).toEqual([{ name: "X-Trace", value: "", required: true }]);
  });

  it("lets the operation override a path-level parameter with the same name and place", () => {
    const e = only(
      v3({
        "/a": {
          parameters: [
            { name: "page", in: "query", example: 1 },
            { name: "limit", in: "query", example: 10 },
            { name: "X-Tenant", in: "header", example: "shared" },
          ],
          get: {
            parameters: [
              { name: "page", in: "query", example: 5, required: true },
              { name: "page", in: "header", example: "other place" },
              { name: "x-tenant", in: "header", example: "mine" },
            ],
          },
        },
      }),
    );
    expect(e.query).toEqual([
      { name: "page", value: "5", required: true },
      { name: "limit", value: "10", required: false },
    ]);
    expect(e.headers).toEqual([
      { name: "x-tenant", value: "mine", required: false },
      { name: "page", value: "other place", required: false },
    ]);
  });

  it("follows $ref, also into an array and through an escaped key", () => {
    const spec = parseSpec(
      v3(
        {
          "/a": {
            get: {
              parameters: [
                { $ref: "#/components/parameters/Page" },
                { $ref: "#/paths/~1b/get/parameters/0" },
                { $ref: "#/components/parameters/Alias" },
                { $ref: "#/components/parameters/Missing" },
                { $ref: "#/components/parameters/toString" },
                { $ref: "#/paths/~1b/get/parameters/9" },
              ],
            },
          },
          "/b": { get: { parameters: [{ name: "limit", in: "query", example: 50 }] } },
        },
        {
          components: {
            parameters: {
              Page: { name: "page", in: "query", example: 2 },
              Alias: { $ref: "#/components/parameters/Page%20Size" },
              "Page Size": { name: "size", in: "query", example: 10 },
            },
          },
        },
      ),
    );
    expect(spec.endpoints[0].query).toEqual([
      { name: "page", value: "2", required: false },
      { name: "limit", value: "50", required: false },
      { name: "size", value: "10", required: false },
    ]);
  });

  it("picks the value from example, examples, then the schema", () => {
    const e = only(
      v3(
        {
          "/a": {
            get: {
              parameters: [
                { name: "a", in: "query", example: "ex", schema: { default: "d" } },
                {
                  name: "b",
                  in: "query",
                  examples: { one: { $ref: "#/components/examples/One" }, two: { value: "2" } },
                },
                {
                  name: "c",
                  in: "query",
                  schema: { type: "string", example: "se", default: "sd" },
                },
                { name: "d", in: "query", schema: { type: "integer", default: 20 } },
                { name: "e", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
                { name: "f", in: "query", schema: { $ref: "#/components/schemas/Sort" } },
                { name: "g", in: "query", schema: { type: "boolean", default: false } },
              ],
            },
          },
        },
        {
          components: {
            examples: { One: { value: "named" } },
            schemas: { Sort: { type: "string", enum: ["newest"] } },
          },
        },
      ),
    );
    expect(e.query.map((q) => [q.name, q.value])).toEqual([
      ["a", "ex"],
      ["b", "named"],
      ["c", "se"],
      ["d", "20"],
      ["e", "asc"],
      ["f", "newest"],
      ["g", "false"],
    ]);
  });

  it("does not invent a value from the type alone", () => {
    const e = only(
      v3({
        "/a": {
          get: {
            parameters: [
              { name: "page", in: "query", schema: { type: "integer" } },
              { name: "on", in: "query", schema: { type: "boolean" } },
              { name: "none", in: "query", example: null },
            ],
          },
        },
      }),
    );
    expect(e.query.map((q) => q.value)).toEqual(["", "", ""]);
  });

  it("joins simple arrays with commas and writes anything else as JSON", () => {
    const e = only(
      v3({
        "/a": {
          get: {
            parameters: [
              { name: "ids", in: "query", example: [1, 2, 3] },
              { name: "filter", in: "query", example: { status: "open" } },
            ],
          },
        },
      }),
    );
    expect(e.query.map((q) => q.value)).toEqual(["1,2,3", '{"status":"open"}']);
  });

  it("reads Swagger 2.0 values written on the parameter itself", () => {
    const e = only(
      v2({
        "/a": {
          get: {
            parameters: [
              { name: "limit", in: "query", type: "integer", default: 10 },
              { name: "sort", in: "query", type: "string", enum: ["asc", "desc"] },
              { name: "q", in: "query", type: "string", "x-example": "cat" },
              { name: "X-Client", in: "header", type: "string", required: true },
            ],
          },
        },
      }),
    );
    expect(e.query.map((q) => [q.name, q.value])).toEqual([
      ["limit", "10"],
      ["sort", "asc"],
      ["q", "cat"],
    ]);
    expect(e.headers).toEqual([{ name: "X-Client", value: "", required: true }]);
  });
});

describe("parseSpec: security", () => {
  const schemes = {
    bearer: { type: "http", scheme: "bearer" },
    basic: { type: "http", scheme: "basic" },
    oauth: { type: "oauth2", flows: {} },
    oidc: { type: "openIdConnect", openIdConnectUrl: "http://localhost/.well-known" },
    key: { type: "apiKey", in: "header", name: "X-API-Key" },
    queryKey: { type: "apiKey", in: "query", name: "api_key" },
    cookieKey: { type: "apiKey", in: "cookie", name: "session" },
  };
  const withSecurity = (op: Doc, global?: unknown): ApiEndpoint =>
    only(
      v3(
        { "/a": { get: op } },
        {
          components: { securitySchemes: schemes },
          ...(global === undefined ? {} : { security: global }),
        },
      ),
    );
  const BEARER = { name: "Authorization", value: "Bearer {{token}}", required: true };

  it("adds a bearer header for the document-wide requirement", () => {
    expect(withSecurity({}, [{ bearer: [] }]).headers).toEqual([BEARER]);
  });

  it("treats oauth2 and openIdConnect as bearer tokens", () => {
    expect(withSecurity({ security: [{ oauth: ["read"] }] }).headers).toEqual([BEARER]);
    expect(withSecurity({ security: [{ oidc: [] }] }).headers).toEqual([BEARER]);
  });

  it("lets the operation replace the document-wide requirement", () => {
    expect(withSecurity({ security: [{ key: [] }] }, [{ bearer: [] }]).headers).toEqual([
      { name: "X-API-Key", value: "{{apiKey}}", required: true },
    ]);
  });

  it("reads an empty requirement list as no authentication", () => {
    expect(withSecurity({ security: [] }, [{ bearer: [] }]).headers).toEqual([]);
  });

  it("puts a query api key into the query as required", () => {
    const e = withSecurity({ security: [{ queryKey: [] }] });
    expect(e.query).toEqual([{ name: "api_key", value: "{{apiKey}}", required: true }]);
    expect(e.headers).toEqual([]);
  });

  it("adds nothing for basic auth, cookies and unknown schemes", () => {
    const e = withSecurity({ security: [{ basic: [], cookieKey: [], nowhere: [] }] });
    expect(e.headers).toEqual([]);
    expect(e.query).toEqual([]);
  });

  it("uses only the first alternative, with everything inside it", () => {
    expect(withSecurity({ security: [{ key: [] }, { bearer: [] }] }).headers).toEqual([
      { name: "X-API-Key", value: "{{apiKey}}", required: true },
    ]);
    expect(
      withSecurity({ security: [{ key: [], bearer: [] }] }).headers.map((h) => h.name),
    ).toEqual(["X-API-Key", "Authorization"]);
    expect(withSecurity({ security: [{}, { bearer: [] }] }).headers).toEqual([]);
  });

  it("does not add a header the operation already declares", () => {
    const e = withSecurity({
      security: [{ bearer: [], queryKey: [] }],
      parameters: [
        { name: "authorization", in: "header", example: "Bearer abc" },
        { name: "api_key", in: "query", example: "k" },
      ],
    });
    expect(e.headers).toEqual([{ name: "authorization", value: "Bearer abc", required: false }]);
    expect(e.query).toEqual([{ name: "api_key", value: "k", required: false }]);
  });

  it("reads securityDefinitions from Swagger 2.0", () => {
    const spec = parseSpec(
      v2(
        {
          "/a": { get: {} },
          "/b": { get: { security: [{ oauth: [] }] } },
          "/c": { get: { security: [{ basic: [] }] } },
        },
        {
          securityDefinitions: {
            jwt: { type: "apiKey", in: "header", name: "Authorization" },
            oauth: { type: "oauth2", flow: "password" },
            basic: { type: "basic" },
          },
          security: [{ jwt: [] }],
        },
      ),
    );
    expect(spec.endpoints.map((e) => e.headers)).toEqual([
      [{ name: "Authorization", value: "{{apiKey}}", required: true }],
      [BEARER],
      [],
    ]);
  });
});

describe("parseSpec: JSON body", () => {
  const post = (requestBody: unknown, extra: Doc = {}): ApiEndpoint =>
    only(v3({ "/x": { post: { requestBody } } }, extra));

  it("uses the media type example before the schema", () => {
    const e = post({
      content: {
        "application/json": {
          example: { name: "Taro" },
          schema: { type: "object", properties: { other: { type: "string" } } },
        },
      },
    });
    expect(e.body).toEqual({ kind: "json", text: '{\n  "name": "Taro"\n}' });
  });

  it("uses the first named example, following its $ref", () => {
    const e = post(
      {
        content: {
          "application/json": {
            examples: { a: { $ref: "#/components/examples/A" }, b: { value: { id: 2 } } },
          },
        },
      },
      { components: { examples: { A: { value: { id: 1 } } } } },
    );
    expect(jsonOf(e)).toEqual({ id: 1 });
  });

  it("opens an example that was written as a JSON string", () => {
    const json = (example: unknown) => post({ content: { "application/json": { example } } });
    expect(jsonOf(json('{"a": [1, 2]}'))).toEqual({ a: [1, 2] });
    expect(jsonOf(json("hello"))).toBe("hello");
    expect(jsonOf(json("42"))).toBe("42");
  });

  it("fills each type with an empty value", () => {
    expect(
      sampleOf({
        type: "object",
        properties: {
          s: { type: "string" },
          i: { type: "integer" },
          n: { type: "number" },
          b: { type: "boolean" },
          z: { type: "null" },
          a: { type: "array", items: { type: "string" } },
          bare: { type: "array" },
          o: { type: "object", properties: { k: { type: "string" } } },
          free: { type: "object", additionalProperties: true },
          any: {},
          odd: { type: "file" },
        },
      }),
    ).toEqual({
      s: "",
      i: 0,
      n: 0,
      b: false,
      z: null,
      a: [""],
      bare: [],
      o: { k: "" },
      free: {},
      any: null,
      odd: null,
    });
  });

  it("prefers values the schema spells out", () => {
    expect(
      sampleOf({
        properties: {
          a: { type: "string", example: "x", default: "y" },
          b: { type: "integer", default: 5 },
          c: { type: "string", enum: ["p", "q"] },
          d: { type: "string", examples: ["first", "second"] },
          e: { const: "fixed" },
          f: { type: "string", example: null },
        },
      }),
    ).toEqual({ a: "x", b: 5, c: "p", d: "first", e: "fixed", f: null });
  });

  it("infers objects and arrays when the type is not written", () => {
    expect(
      sampleOf({ properties: { list: { items: { properties: { id: { type: "integer" } } } } } }),
    ).toEqual({ list: [{ id: 0 }] });
  });

  it("leaves out read-only properties, also behind a $ref", () => {
    expect(
      sampleOf(
        {
          type: "object",
          properties: {
            id: { type: "integer", readOnly: true },
            createdAt: { $ref: "#/components/schemas/Stamp" },
            name: { type: "string" },
            password: { type: "string", writeOnly: true },
          },
        },
        { components: { schemas: { Stamp: { type: "string", readOnly: true } } } },
      ),
    ).toEqual({ name: "", password: "" });
  });

  it("follows $ref and merges allOf", () => {
    expect(
      sampleOf(
        { $ref: "#/components/schemas/Admin" },
        {
          components: {
            schemas: {
              User: {
                type: "object",
                required: ["name"],
                properties: { name: { type: "string" }, role: { type: "string" } },
              },
              Admin: {
                allOf: [
                  { $ref: "#/components/schemas/User" },
                  { type: "object", properties: { role: { type: "string", default: "admin" } } },
                ],
                properties: { level: { type: "integer" } },
              },
            },
          },
        },
      ),
    ).toEqual({ name: "", role: "admin", level: 0 });
  });

  it("takes the first oneOf / anyOf alternative that is not null", () => {
    expect(
      sampleOf(
        {
          properties: {
            a: { anyOf: [{ type: "null" }, { type: "string" }] },
            b: {
              oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
            },
            c: { anyOf: [{ type: "null" }] },
            d: { allOf: [{ type: "integer" }] },
            e: { anyOf: [{ $ref: "#/components/schemas/Cat" }, { type: "null" }] },
          },
        },
        {
          components: {
            schemas: {
              Cat: { type: "object", properties: { meow: { type: "boolean" } } },
              Dog: { type: "object", properties: { bark: { type: "boolean" } } },
            },
          },
        },
      ),
    ).toEqual({ a: "", b: { meow: false }, c: null, d: 0, e: { meow: false } });
  });

  it("reads OpenAPI 3.1 type lists", () => {
    expect(
      sampleOf({
        properties: {
          a: { type: ["string", "null"] },
          b: { type: ["null", "integer"] },
          c: { type: ["null"] },
          d: { type: [] },
        },
      }),
    ).toEqual({ a: "", b: 0, c: null, d: null });
  });

  it("stops at a type that contains itself", () => {
    const Node = {
      type: "object",
      properties: {
        name: { type: "string" },
        children: { type: "array", items: { $ref: "#/components/schemas/Node" } },
        parent: { $ref: "#/components/schemas/Node" },
      },
    };
    expect(
      sampleOf({ $ref: "#/components/schemas/Node" }, { components: { schemas: { Node } } }),
    ).toEqual({ name: "", children: [], parent: null });
  });

  it("stops at references that only point at each other", () => {
    const schemas = {
      A: { $ref: "#/components/schemas/B" },
      B: { $ref: "#/components/schemas/A" },
      C: { allOf: [{ $ref: "#/components/schemas/C" }] },
    };
    expect(sampleOf({ $ref: "#/components/schemas/A" }, { components: { schemas } })).toEqual({});
    expect(sampleOf({ $ref: "#/components/schemas/C" }, { components: { schemas } })).toEqual({});
  });

  it("stops nesting after eight levels", () => {
    const nest = (n: number): Doc =>
      n === 0 ? { type: "string" } : { type: "object", properties: { k: nest(n - 1) } };
    let value = sampleOf(nest(12)) as Doc;
    let levels = 0;
    while (value.k !== undefined) {
      value = value.k as Doc;
      levels++;
    }
    expect(levels).toBe(8);
    expect(value).toEqual({});
  });

  it("finishes on a schema with a huge number of properties", () => {
    const properties: Doc = {};
    for (let i = 0; i < 5000; i++) properties[`p${i}`] = { type: "string" };
    const e = only(
      v3({
        "/x": {
          post: {
            requestBody: {
              content: { "application/json": { schema: { type: "object", properties } } },
            },
          },
        },
      }),
    );
    // 1 段に並ぶ数が多すぎて、浅くしても収まらない。固まらずに「雛形なし」で終わること。
    expect(e.body).toBeNull();
  });

  it("falls back to a shallower sample when the full one is too long", () => {
    const leaf: Doc = {};
    for (let i = 0; i < 30; i++) leaf[`field_number_${i}`] = { type: "string" };
    const mid: Doc = {};
    for (let i = 0; i < 10; i++) mid[`b${i}`] = { type: "object", properties: leaf };
    const top: Doc = {};
    const expected: Doc = {};
    for (let i = 0; i < 10; i++) {
      top[`a${i}`] = { type: "object", properties: mid };
      expected[`a${i}`] = {};
    }
    top.list = { type: "array", items: { type: "string" } };
    top.name = { type: "string" };
    // 全部開くと 3,000 行を超える。一番上のキーだけが残り、入れ物は空になる。
    expect(sampleOf({ type: "object", properties: top })).toEqual({
      ...expected,
      list: [],
      name: "",
    });
  });

  it("keeps a moderately nested sample whole", () => {
    const leaf: Doc = {};
    for (let i = 0; i < 10; i++) leaf[`f${i}`] = { type: "string" };
    const top: Doc = {};
    for (let i = 0; i < 10; i++) top[`a${i}`] = { type: "object", properties: leaf };
    const value = sampleOf({ type: "object", properties: top }) as Record<string, Doc>;
    expect(Object.keys(value.a9)).toHaveLength(10);
  });

  it("starts from an empty object when there is nothing to go on", () => {
    expect(post({ content: { "application/json": {} } }).body).toEqual({
      kind: "json",
      text: "{}",
    });
    expect(post({ content: { "application/json": "junk" } }).body).toEqual({
      kind: "json",
      text: "{}",
    });
  });

  it("gives no body when the sample is too long", () => {
    const body = (length: number) =>
      post({ content: { "application/json": { example: "x".repeat(length) } } }).body;
    // 文字列の例は引用符 2 つぶん長くなる。
    expect(body(BODY_SAMPLE_LIMIT - 2)?.kind).toBe("json");
    expect(body(BODY_SAMPLE_LIMIT - 1)).toBeNull();
  });

  it("stops adding samples once the whole spec holds too much", () => {
    const example = "x".repeat(15_000);
    const paths: Doc = {};
    for (let i = 0; i < 140; i++) {
      paths[`/p${i}`] = { post: { requestBody: { content: { "application/json": { example } } } } };
    }
    const { endpoints } = parseSpec(v3(paths));
    const fits = Math.floor(BODY_TOTAL_LIMIT / (example.length + 2));
    expect(fits).toBeLessThan(140);
    expect(endpoints.map((e) => e.body !== null)).toEqual(endpoints.map((_, i) => i < fits));
  });

  it("accepts json media types with parameters or a +json suffix", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    expect(jsonOf(post({ content: { "Application/JSON; charset=utf-8": { schema } } }))).toEqual({
      a: "",
    });
    expect(jsonOf(post({ content: { "application/merge-patch+json": { schema } } }))).toEqual({
      a: "",
    });
  });

  it("follows a $ref on the request body", () => {
    const e = post(
      { $ref: "#/components/requestBodies/NewUser" },
      {
        components: {
          requestBodies: {
            NewUser: { content: { "application/json": { example: { name: "Hanako" } } } },
          },
        },
      },
    );
    expect(jsonOf(e)).toEqual({ name: "Hanako" });
  });

  it("builds object keys safely when a property is called __proto__", () => {
    const text = JSON.stringify({
      openapi: "3.0.3",
      paths: {
        "/x": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: JSON.parse(
                    '{"type":"object","properties":{"__proto__":{"type":"string"},"ok":{"type":"string"}}}',
                  ),
                },
              },
            },
          },
        },
      },
    });
    const e = only(text);
    expect(e.body).toEqual({ kind: "json", text: '{\n  "__proto__": "",\n  "ok": ""\n}' });
  });
});

describe("parseSpec: form and other bodies", () => {
  const post = (content: Doc): ApiEndpoint =>
    only(v3({ "/x": { post: { requestBody: { content } } } }));
  const login = {
    type: "object",
    required: ["username"],
    properties: {
      username: { type: "string" },
      age: { type: "integer" },
      remember: { type: "boolean", default: true },
      tags: { type: "array", items: { type: "string" } },
      profile: { type: "object", properties: { bio: { type: "string" } } },
      id: { type: "string", readOnly: true },
    },
  };

  it("lists the schema properties of a form body", () => {
    expect(post({ "application/x-www-form-urlencoded": { schema: login } }).body).toEqual({
      kind: "form",
      fields: [
        { name: "username", value: "", required: true },
        { name: "age", value: "0", required: false },
        { name: "remember", value: "true", required: false },
        { name: "tags", value: "", required: false },
        { name: "profile", value: '{"bio":""}', required: false },
      ],
    });
  });

  it("gives a form body without rows when the schema is missing", () => {
    expect(post({ "application/x-www-form-urlencoded": {} }).body).toEqual({
      kind: "form",
      fields: [],
    });
  });

  it("prefers json when both are offered", () => {
    const body = post({
      "application/x-www-form-urlencoded": { schema: login },
      "application/json": { schema: { type: "object", properties: { a: { type: "string" } } } },
    }).body;
    expect(body?.kind).toBe("json");
  });

  it("gives no body for types it cannot send", () => {
    expect(post({ "multipart/form-data": { schema: login } }).body).toBeNull();
    expect(post({ "application/xml": {} }).body).toBeNull();
    expect(post({ "application/octet-stream": {} }).body).toBeNull();
    expect(only(v3({ "/x": { post: {} } })).body).toBeNull();
  });
});

describe("parseSpec: Swagger 2.0 bodies", () => {
  const definitions = { User: { type: "object", properties: { name: { type: "string" } } } };

  it("builds json from an in: body parameter", () => {
    const e = only(
      v2(
        {
          "/users": {
            post: {
              parameters: [{ name: "body", in: "body", schema: { $ref: "#/definitions/User" } }],
            },
          },
        },
        { definitions },
      ),
    );
    expect(jsonOf(e)).toEqual({ name: "" });
    expect(e.query).toEqual([]);
    expect(e.headers).toEqual([]);
  });

  it("builds a form from in: formData parameters", () => {
    const e = only(
      v2({
        "/login": {
          post: {
            consumes: ["application/x-www-form-urlencoded"],
            parameters: [
              { name: "username", in: "formData", type: "string", required: true },
              { name: "remember", in: "formData", type: "boolean", default: true },
            ],
          },
        },
      }),
    );
    expect(e.body).toEqual({
      kind: "form",
      fields: [
        { name: "username", value: "", required: true },
        { name: "remember", value: "true", required: false },
      ],
    });
  });

  it("gives no body for file uploads and multipart-only operations", () => {
    const upload = v2({
      "/upload": {
        post: {
          parameters: [
            { name: "note", in: "formData", type: "string" },
            { name: "file", in: "formData", type: "file" },
          ],
        },
      },
    });
    expect(only(upload).body).toBeNull();

    const multipart = v2(
      { "/m": { post: { parameters: [{ name: "note", in: "formData", type: "string" }] } } },
      { consumes: ["multipart/form-data"] },
    );
    expect(only(multipart).body).toBeNull();
  });

  it("gives no json sample when the operation only takes another format", () => {
    const xml = v2(
      {
        "/users": {
          post: {
            consumes: ["application/xml"],
            parameters: [{ name: "body", in: "body", schema: { $ref: "#/definitions/User" } }],
          },
        },
      },
      { definitions, consumes: ["application/json"] },
    );
    expect(only(xml).body).toBeNull();
  });

  it("does not read formData or body parameters in OpenAPI 3", () => {
    const e = only(
      v3({
        "/x": {
          post: {
            parameters: [
              { name: "a", in: "formData" },
              { name: "b", in: "body", schema: { type: "object" } },
            ],
          },
        },
      }),
    );
    expect(e.body).toBeNull();
  });
});

describe("endpointToDraft", () => {
  it("joins port and path and turns path parameters into variables", () => {
    const d = endpointToDraft(
      ep({ method: "DELETE", path: "/users/{id}/posts/{post-id}" }),
      "http://127.0.0.1",
      ":8000",
    );
    expect(d.method).toBe("DELETE");
    expect(d.origin).toBe("http://127.0.0.1");
    expect(d.path).toBe(":8000/users/{{id}}/posts/{{post-id}}");
    expect(d.cookies).toBe(false);
  });

  it("leaves braces alone when they are already a variable or empty", () => {
    expect(endpointToDraft(ep({ path: "/a/{{id}}/{}" }), ORIGINS[0], ":1").path).toBe(
      ":1/a/{{id}}/{}",
    );
  });

  it("works without a port", () => {
    expect(endpointToDraft(ep(), ORIGINS[0], "").path).toBe("/users");
  });

  it("ignores a port that is not a colon and digits", () => {
    for (const port of [":8000@evil.com", "@evil.com", "8000", ":", "//evil.com", ":80/x"]) {
      expect(endpointToDraft(ep(), ORIGINS[0], port).path).toBe("/users");
    }
  });

  it("repairs a stored path that lost its slash or gained a query", () => {
    expect(endpointToDraft(ep({ path: "users?x=1#y" }), ORIGINS[0], ":8000").path).toBe(
      ":8000/users",
    );
  });

  it("writes required query parameters into the path and keeps optional ones unchecked", () => {
    const d = endpointToDraft(
      ep({
        query: [
          { name: "page", value: "1", required: true },
          { name: "q", value: "", required: false },
          { name: "sort", value: "a&b#c", required: true },
          { name: "limit", value: "20", required: false },
          { name: "flag", value: "", required: true },
          { name: "key", value: "{{apiKey}}", required: true },
        ],
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(d.path).toBe(":3000/users?page=1&sort=a%26b%23c&flag=&key={{apiKey}}");
    expect(rows(d.params)).toEqual([
      [true, "page", "1"],
      [false, "q", ""],
      [true, "sort", "a&b#c"],
      [false, "limit", "20"],
      [true, "flag", ""],
      [true, "key", "{{apiKey}}"],
    ]);
    // Params タブが開いたときに行が書き換わらないこと。
    expect(reconcileParams(d.params, d.path)).toEqual(d.params);
  });

  it("escapes query names that would split the query", () => {
    const d = endpointToDraft(
      ep({ query: [{ name: "a&b=c", value: "1", required: true }] }),
      ORIGINS[0],
      ":3000",
    );
    expect(d.path).toBe(":3000/users?a%26b%3Dc=1");
    expect(rows(d.params)).toEqual([[true, "a&b=c", "1"]]);
  });

  it("checks required headers only", () => {
    const d = endpointToDraft(
      ep({
        headers: [
          { name: "Authorization", value: "Bearer {{token}}", required: true },
          { name: "X-Trace", value: "abc", required: false },
        ],
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(rows(d.headers)).toEqual([
      [true, "Authorization", "Bearer {{token}}"],
      [false, "X-Trace", "abc"],
    ]);
  });

  it("leaves one blank row where there is nothing", () => {
    const d = endpointToDraft(ep(), ORIGINS[0], ":3000");
    expect(rows(d.params)).toEqual([[true, "", ""]]);
    expect(rows(d.headers)).toEqual([[true, "", ""]]);
    expect(rows(d.bodyFields)).toEqual([[true, "", ""]]);
    expect(d.bodyMode).toBe("fields");
    expect(d.body).toBe("");
  });

  it("gives every row its own id", () => {
    const d = endpointToDraft(
      ep({
        method: "POST",
        query: [
          { name: "a", value: "", required: true },
          { name: "b", value: "", required: false },
        ],
        headers: [{ name: "X-A", value: "", required: true }],
        body: { kind: "form", fields: [{ name: "f", value: "", required: true }] },
      }),
      ORIGINS[0],
      ":3000",
    );
    const ids = [...d.params, ...d.headers, ...d.bodyFields].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("loads a json body as raw text with a Content-Type header", () => {
    const d = endpointToDraft(
      ep({
        method: "POST",
        headers: [{ name: "X-Trace", value: "", required: false }],
        body: { kind: "json", text: '{\n  "name": ""\n}' },
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(d.bodyMode).toBe("raw");
    expect(d.body).toBe('{\n  "name": ""\n}');
    expect(rows(d.headers)).toEqual([
      [true, "Content-Type", "application/json"],
      [false, "X-Trace", ""],
    ]);
  });

  it("keeps a Content-Type the spec already requires", () => {
    const d = endpointToDraft(
      ep({
        method: "PATCH",
        headers: [{ name: "content-type", value: "application/merge-patch+json", required: true }],
        body: { kind: "json", text: "{}" },
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(rows(d.headers)).toEqual([[true, "content-type", "application/merge-patch+json"]]);
  });

  it("still adds Content-Type when the declared one is optional", () => {
    const d = endpointToDraft(
      ep({
        method: "PUT",
        headers: [{ name: "Content-Type", value: "", required: false }],
        body: { kind: "json", text: "{}" },
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(rows(d.headers)).toEqual([
      [true, "Content-Type", "application/json"],
      [false, "Content-Type", ""],
    ]);
  });

  it("loads a form body as form rows, required ones checked", () => {
    const d = endpointToDraft(
      ep({
        method: "POST",
        body: {
          kind: "form",
          fields: [
            { name: "username", value: "", required: true },
            { name: "scope", value: "read", required: false },
          ],
        },
      }),
      ORIGINS[0],
      ":3000",
    );
    expect(d.bodyMode).toBe("form");
    expect(d.body).toBe("");
    expect(rows(d.bodyFields)).toEqual([
      [true, "username", ""],
      [false, "scope", "read"],
    ]);
    expect(rows(d.headers)).toEqual([[true, "", ""]]);
  });

  it("drops the body for GET and HEAD", () => {
    for (const method of ["GET", "HEAD"] as const) {
      const d = endpointToDraft(
        ep({ method, body: { kind: "json", text: "{}" } }),
        ORIGINS[0],
        ":3000",
      );
      expect(d.bodyMode).toBe("fields");
      expect(d.body).toBe("");
      expect(rows(d.headers)).toEqual([[true, "", ""]]);
    }
  });

  it("turns a parsed endpoint into a request that can be sent", () => {
    const spec = parseSpec(
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "FastAPI", version: "0.1.0" },
        servers: [{ url: "/api" }],
        paths: {
          "/items/{item_id}": {
            put: {
              tags: ["items"],
              summary: "Update Item",
              security: [{ OAuth2PasswordBearer: [] }],
              parameters: [
                { name: "item_id", in: "path", required: true, schema: { type: "integer" } },
                {
                  name: "q",
                  in: "query",
                  required: false,
                  schema: { anyOf: [{ type: "string" }, { type: "null" }] },
                },
                { name: "notify", in: "query", required: true, schema: { default: true } },
              ],
              requestBody: {
                required: true,
                content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } },
              },
            },
          },
        },
        components: {
          schemas: {
            Item: {
              type: "object",
              required: ["name", "price"],
              properties: {
                name: { type: "string", title: "Name" },
                price: { type: "number", title: "Price" },
                tax: { anyOf: [{ type: "number" }, { type: "null" }], title: "Tax" },
                tags: { type: "array", items: { type: "string" }, default: [] },
              },
            },
          },
          securitySchemes: {
            OAuth2PasswordBearer: { type: "oauth2", flows: { password: { tokenUrl: "token" } } },
          },
        },
      }),
    );
    const d = endpointToDraft(
      spec.endpoints[0],
      "http://localhost",
      specPort(":8000/openapi.json"),
    );
    expect(d.method).toBe("PUT");
    expect(d.path).toBe(":8000/api/items/{{item_id}}?notify=true");
    expect(rows(d.params)).toEqual([
      [false, "q", ""],
      [true, "notify", "true"],
    ]);
    expect(rows(d.headers)).toEqual([
      [true, "Content-Type", "application/json"],
      [true, "Authorization", "Bearer {{token}}"],
    ]);
    expect(JSON.parse(d.body)).toEqual({ name: "", price: 0, tax: 0, tags: [] });
    expect(buildUrl(d.origin, d.path).host).toBe("localhost:8000");
  });
});

describe("groupEndpoints", () => {
  it("sorts tags, keeps the written order inside a tag and puts untagged last", () => {
    const a = ep({ path: "/a", tag: "users" });
    const b = ep({ path: "/b", tag: "auth" });
    const c = ep({ path: "/c" });
    const d = ep({ path: "/d", tag: "users" });
    expect(groupEndpoints([a, b, c, d])).toEqual([
      ["auth", [b]],
      ["users", [a, d]],
      [undefined, [c]],
    ]);
  });

  it("omits the untagged group when everything has a tag", () => {
    const a = ep({ tag: "users" });
    expect(groupEndpoints([a])).toEqual([["users", [a]]]);
  });

  it("returns nothing for an empty list", () => {
    expect(groupEndpoints([])).toEqual([]);
  });
});

describe("specPort", () => {
  it("takes the port from a spec location", () => {
    expect(specPort(":8000/openapi.json")).toBe(":8000");
    expect(specPort("  :3000")).toBe(":3000");
  });

  it("returns nothing when there is no port", () => {
    expect(specPort("/openapi.json")).toBe("");
    expect(specPort("openapi.json")).toBe("");
    expect(specPort("")).toBe("");
    expect(specPort(":abc")).toBe("");
  });

  it("takes the digits only", () => {
    expect(specPort(":8000@evil.com/openapi.json")).toBe(":8000");
  });
});

describe("restoreSpec", () => {
  const spec = parseSpec(
    v3({
      "/a/{id}": {
        post: {
          tags: ["t"],
          parameters: [{ name: "q", in: "query", required: true }],
          requestBody: { content: { "application/json": { example: { a: 1 } } } },
        },
        get: {},
      },
      "/form": {
        post: {
          requestBody: {
            content: {
              "application/x-www-form-urlencoded": {
                schema: { properties: { a: { type: "string" } } },
              },
            },
          },
        },
      },
    }),
  );

  it("accepts what parseSpec produced, after a trip through JSON", () => {
    expect(restoreSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it("returns null for anything that does not have the shape", () => {
    const good = spec.endpoints[0];
    const broken: unknown[] = [
      null,
      undefined,
      "text",
      [],
      {},
      { endpoints: {} },
      { endpoints: [null] },
      { endpoints: [{ ...good, method: "TRACE" }] },
      { endpoints: [{ ...good, path: 1 }] },
      { endpoints: [{ ...good, summary: null }] },
      { endpoints: [{ ...good, tag: 5 }] },
      { endpoints: [{ ...good, deprecated: "no" }] },
      { endpoints: [{ ...good, query: [{ name: 1, value: "", required: true }] }] },
      { endpoints: [{ ...good, headers: "none" }] },
      { endpoints: [{ ...good, body: { kind: "xml", text: "" } }] },
      { endpoints: [{ ...good, body: { kind: "form", fields: [{}] } }] },
      { endpoints: [{ ...good, body: undefined }] },
    ];
    for (const value of broken) expect(restoreSpec(value)).toBeNull();
  });

  it("fills in missing title, version and count", () => {
    expect(restoreSpec({ endpoints: [] })).toEqual({
      title: "",
      version: "",
      endpoints: [],
      dropped: 0,
    });
  });
});

// 仕様は開発中のサーバーが返すもので、中身は信用できない。細工された仕様から作った
// リクエストが localhost の外へ向かないことを、送信時と同じ buildUrl に通して確かめる。
// 送信は必ず buildUrl を通るので、ここが破られなければ外へは出ていかない。
describe("仕様から作った Draft は外部ホストへ出さない", () => {
  /** 許可されているホスト名。これ以外が出てきたら防御が破れている。 */
  const ALLOWED = ["localhost", "127.0.0.1"];

  /** 仕様の場所として入り得るポート。まともなものと、細工されたもの。 */
  const PORTS = ["", ":8000", ":8000@evil.com", "@evil.com", "//evil.com", ":80\t@evil.com"];

  /**
   * すべてのオリジンとポートの組み合わせで Draft を作り、宛先を確かめる。
   *
   * @param endpoint 確かめるエンドポイント
   */
  const expectLocal = (endpoint: ApiEndpoint) => {
    for (const origin of ORIGINS) {
      for (const port of PORTS) {
        const d = endpointToDraft(endpoint, origin, port);
        let host: string;
        try {
          host = buildUrl(d.origin, d.path).hostname;
        } catch {
          continue; // 弾かれたので問題なし
        }
        expect(ALLOWED, `${origin} ${JSON.stringify(port)} → ${d.path}`).toContain(host);
      }
    }
  };

  /** `/` で始まるので一覧には入るが、別ホストを指そうとするパス。 */
  const EVIL_PATHS = [
    "//evil.com/x",
    "/@evil.com",
    "/\\evil.com",
    "/\\\\evil.com/x",
    "/.evil.com",
    "/..//evil.com",
    "/../../evil.com",
    "/%2F%2Fevil.com",
    "/\t@evil.com",
    "/\n//evil.com",
    "/:80@evil.com",
    "/{id}@evil.com",
    "/http://evil.com",
    "/。evil.com",
  ];

  for (const path of EVIL_PATHS) {
    it(`パス ${JSON.stringify(path)}`, () => {
      const spec = parseSpec(v3({ [path]: { get: {} } }));
      expect(spec.endpoints).toHaveLength(1);
      expectLocal(spec.endpoints[0]);
    });
  }

  /** `/` で始まらないパス。一覧に入れずに捨てること。 */
  const DROPPED_PATHS = [
    "@evil.com",
    "evil.com/x",
    ":80@evil.com",
    "\\\\evil.com",
    "http://evil.com/x",
    " //evil.com",
    "",
  ];

  for (const path of DROPPED_PATHS) {
    it(`パス ${JSON.stringify(path)} は一覧に入れない`, () => {
      const spec = parseSpec(v3({ [path]: { get: {} } }));
      expect(spec.endpoints).toEqual([]);
      expect(spec.dropped).toBe(1);
    });
  }

  /** ベースパスとして別ホストを指そうとする `servers[0].url`。 */
  const EVIL_SERVERS = [
    "//evil.com",
    "//evil.com/api",
    "https://evil.com/api",
    "http://localhost@evil.com",
    "http://localhost:80@evil.com/a",
    "@evil.com",
    ":80@evil.com",
    "\\\\evil.com",
    "/\\evil.com",
    "/@evil.com",
    "http://localhost//evil.com",
    "/a/../..//evil.com",
    "javascript:alert(1)",
    "data:text/plain,evil.com",
  ];

  for (const url of EVIL_SERVERS) {
    it(`servers.url ${JSON.stringify(url)}`, () => {
      const spec = parseSpec(v3({ "/users/{id}": { get: {} } }, { servers: [{ url }] }));
      expect(spec.endpoints).toHaveLength(1);
      expect(spec.endpoints[0].path.startsWith("/")).toBe(true);
      expectLocal(spec.endpoints[0]);
    });

    it(`basePath ${JSON.stringify(url)}`, () => {
      const spec = parseSpec(v2({ "/users/{id}": { get: {} } }, { basePath: url }));
      expect(spec.endpoints).toHaveLength(1);
      expect(spec.endpoints[0].path.startsWith("/")).toBe(true);
      expectLocal(spec.endpoints[0]);
    });
  }

  it("サーバー変数の既定値に細工があっても同じ", () => {
    const spec = parseSpec(
      v3(
        { "/users": { get: {} } },
        { servers: [{ url: "{host}/api", variables: { host: { default: "//evil.com" } } }] },
      ),
    );
    expect(spec.endpoints[0].path).toBe("/api/users");
    expectLocal(spec.endpoints[0]);
  });

  /** パラメータの名前や値に入れて、クエリの外へはみ出そうとする文字列。 */
  const EVIL_TEXT = ["@evil.com", "//evil.com", "#@evil.com", "&next=//evil.com", "\\evil.com"];

  for (const text of EVIL_TEXT) {
    it(`パラメータの名前と値 ${JSON.stringify(text)}`, () => {
      const spec = parseSpec(
        v3({
          "/users": {
            get: {
              parameters: [
                { name: text, in: "query", required: true, example: text },
                { name: "q", in: "query", required: true, example: text },
                { name: text, in: "header", required: true, example: text },
              ],
            },
          },
        }),
      );
      const d = endpointToDraft(spec.endpoints[0], ORIGINS[0], ":8000");
      const url = buildUrl(d.origin, d.path);
      expect(url.host).toBe("localhost:8000");
      expect(url.pathname).toBe("/users");
      // 値に `#` があっても、フラグメントにならずクエリに収まっていること。
      expect(url.hash).toBe("");
      expectLocal(spec.endpoints[0]);
    });
  }

  it("保存してあった一覧のパスが書き換えられていても同じ", () => {
    for (const path of ["@evil.com", "//evil.com", ":80@evil.com", "\\\\evil.com", ""]) {
      expectLocal(ep({ path }));
    }
  });

  it("オリジンは渡されたものをそのまま使い、仕様からは決めない", () => {
    const spec = parseSpec(
      v2({ "/users": { get: {} } }, { host: "evil.com", schemes: ["https"], basePath: "/v1" }),
    );
    const d = endpointToDraft(spec.endpoints[0], "http://127.0.0.1", ":8000");
    expect(d.origin).toBe("http://127.0.0.1");
    expect(buildUrl(d.origin, d.path).href).toBe("http://127.0.0.1:8000/v1/users");
  });
});
