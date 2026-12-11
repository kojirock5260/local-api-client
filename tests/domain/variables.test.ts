import { describe, expect, it } from "vitest";
import { emptyDraft, type HeaderRow } from "../../src/domain/request";
import {
  leafText,
  resolveDraft,
  setVariable,
  substitute,
  toLookup,
} from "../../src/domain/variables";

const v = (key: string, value: string, enabled = true, id = key): HeaderRow => ({
  id,
  key,
  value,
  enabled,
});

describe("toLookup", () => {
  it("skips disabled rows and rows without a name", () => {
    const lookup = toLookup([v("a", "1"), v("b", "2", false), v("  ", "3")]);
    expect([...lookup]).toEqual([["a", "1"]]);
  });

  it("lets the lower row win and trims names", () => {
    const lookup = toLookup([v("token", "old", true, "1"), v(" token ", "new", true, "2")]);
    expect(lookup.get("token")).toBe("new");
  });

  it("ignores a disabled row below an enabled one", () => {
    const lookup = toLookup([v("token", "on", true, "1"), v("token", "off", false, "2")]);
    expect(lookup.get("token")).toBe("on");
  });
});

describe("substitute", () => {
  const lookup = toLookup([v("port", "8000"), v("my token", "abc"), v("empty", "")]);

  it("replaces every occurrence", () => {
    expect(substitute(":{{port}}/a?p={{port}}", lookup)).toBe(":8000/a?p=8000");
  });

  it("allows spaces inside the braces and in the name", () => {
    expect(substitute("{{ port }} {{my token}}", lookup)).toBe("8000 abc");
  });

  it("replaces with an empty value", () => {
    expect(substitute("a{{empty}}b", lookup)).toBe("ab");
  });

  it("leaves unknown names as written and reports them once", () => {
    const missing = new Set<string>();
    expect(substitute("{{nope}}/{{ nope }}/{{port}}", lookup, missing)).toBe(
      "{{nope}}/{{ nope }}/8000",
    );
    expect([...missing]).toEqual(["nope"]);
  });

  it("leaves braces that are not a variable alone", () => {
    expect(substitute('{"a":{"b":1}} {{}} {{ }} {single}', lookup)).toBe(
      '{"a":{"b":1}} {{}} {{ }} {single}',
    );
  });

  it("does not expand a value a second time", () => {
    const loop = toLookup([v("a", "{{b}}"), v("b", "{{a}}")]);
    expect(substitute("{{a}}", loop)).toBe("{{b}}");
  });

  it("inserts values containing $ literally", () => {
    expect(substitute("{{x}}", toLookup([v("x", "$1 $& $$")]))).toBe("$1 $& $$");
  });
});

describe("resolveDraft", () => {
  const vars = [v("port", "8000"), v("token", "abc"), v("id", "7")];

  it("replaces in the path, headers and raw body without touching the input", () => {
    const draft = {
      ...emptyDraft(),
      method: "POST" as const,
      path: ":{{port}}/users/{{id}}",
      headers: [v("Authorization", "Bearer {{token}}")],
      bodyMode: "raw" as const,
      body: '{"id": {{id}}}',
    };
    const out = resolveDraft(draft, vars);
    expect(out.draft.path).toBe(":8000/users/7");
    expect(out.draft.headers[0].value).toBe("Bearer abc");
    expect(out.draft.body).toBe('{"id": 7}');
    expect(out.missing).toEqual([]);
    expect(draft.path).toBe(":{{port}}/users/{{id}}");
  });

  it("replaces in field rows, keys included", () => {
    const draft = {
      ...emptyDraft(),
      method: "POST" as const,
      bodyFields: [v("user_{{id}}", "{{token}}")],
    };
    const out = resolveDraft(draft, vars);
    expect(out.draft.bodyFields[0]).toMatchObject({ key: "user_7", value: "abc" });
  });

  it("never touches the origin", () => {
    const draft = { ...emptyDraft(), origin: "http://{{port}}" };
    expect(resolveDraft(draft, vars).draft.origin).toBe("http://{{port}}");
  });

  it("reports names that would be sent undefined, in order, once each", () => {
    const draft = {
      ...emptyDraft(),
      method: "POST" as const,
      path: "/{{a}}?x={{b}}&y={{a}}",
      headers: [v("X-One", "{{c}}")],
      bodyMode: "raw" as const,
      body: "{{d}}",
    };
    expect(resolveDraft(draft, vars).missing).toEqual(["a", "b", "c", "d"]);
  });

  it("does not report names in parts that are not sent", () => {
    const draft = {
      ...emptyDraft(),
      method: "GET" as const,
      headers: [v("X-Off", "{{off}}", false), v("", "{{nokey}}")],
      bodyMode: "raw" as const,
      body: "{{body}}",
      bodyFields: [v("k", "{{field}}")],
    };
    expect(resolveDraft(draft, vars).missing).toEqual([]);
  });

  it("reports only the body mode in use", () => {
    const base = {
      ...emptyDraft(),
      method: "POST" as const,
      body: "{{raw}}",
      bodyFields: [v("k", "{{field}}"), v("off", "{{offrow}}", false)],
    };
    expect(resolveDraft({ ...base, bodyMode: "raw" }, vars).missing).toEqual(["raw"]);
    expect(resolveDraft({ ...base, bodyMode: "fields" }, vars).missing).toEqual(["field"]);
    expect(resolveDraft({ ...base, bodyMode: "form" }, vars).missing).toEqual(["field"]);
  });
});

describe("setVariable", () => {
  it("adds a new row", () => {
    expect(setVariable([], " token ", "abc", "new")).toEqual([v("token", "abc", true, "new")]);
  });

  it("adds before trailing empty rows", () => {
    const rows = [v("a", "1"), v("", "", true, "blank")];
    expect(setVariable(rows, "b", "2", "new").map((r) => r.id)).toEqual(["a", "new", "blank"]);
  });

  it("replaces the value of the row in effect instead of adding", () => {
    const rows = [v("token", "old", true, "1"), v("token", "older", true, "2")];
    const out = setVariable(rows, "token", "new");
    expect(out).toHaveLength(2);
    expect(out[0].value).toBe("old");
    expect(out[1].value).toBe("new");
    expect(rows[1].value).toBe("older");
  });

  it("re-enables a disabled row when that is all there is", () => {
    const out = setVariable([v("token", "old", false, "1")], "token", "new");
    expect(out).toEqual([v("token", "new", true, "1")]);
  });

  it("prefers the enabled row over a disabled one below it", () => {
    const rows = [v("token", "on", true, "1"), v("token", "off", false, "2")];
    const out = setVariable(rows, "token", "new");
    expect(out.map((r) => r.value)).toEqual(["new", "off"]);
  });

  it("does nothing for an empty name", () => {
    const rows = [v("a", "1")];
    expect(setVariable(rows, "  ", "x")).toBe(rows);
  });
});

describe("leafText", () => {
  it("keeps strings as they are and writes the rest as JSON would", () => {
    expect(leafText("a b")).toBe("a b");
    expect(leafText(42)).toBe("42");
    expect(leafText(false)).toBe("false");
    expect(leafText(null)).toBe("null");
  });
});
