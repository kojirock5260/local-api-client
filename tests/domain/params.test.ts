import { describe, expect, it } from "vitest";
import { editParam, querySegments, reconcileParams, removeParam } from "../../src/domain/params";
import type { HeaderRow } from "../../src/domain/request";

const row = (id: string, key: string, value: string, enabled = true): HeaderRow => ({
  id,
  key,
  value,
  enabled,
});

/** 行の中身だけを比べやすい形にする。id は見ない。 */
const view = (rows: HeaderRow[]) => rows.map((r) => [r.key, r.value, r.enabled]);

describe("querySegments", () => {
  it("returns nothing when there is no query", () => {
    expect(querySegments(":3000/users")).toEqual([]);
    expect(querySegments(":3000/users?")).toEqual([]);
  });

  it("splits on & and drops empty segments", () => {
    expect(querySegments(":3000/users?a=1&&b=2&")).toEqual(["a=1", "b=2"]);
  });

  it("stops at the fragment", () => {
    expect(querySegments(":3000/users?a=1#top")).toEqual(["a=1"]);
  });

  it("ignores a question mark inside the fragment", () => {
    expect(querySegments(":3000/users#top?a=1")).toEqual([]);
  });
});

describe("reconcileParams", () => {
  it("returns one empty row when there is nothing", () => {
    expect(view(reconcileParams(undefined, ":3000/"))).toEqual([["", "", true]]);
    expect(view(reconcileParams([], ":3000/"))).toEqual([["", "", true]]);
  });

  it("builds rows from the query, splitting at the first =", () => {
    expect(view(reconcileParams([], ":3000/users?page=2&q=a=b&flag"))).toEqual([
      ["page", "2", true],
      ["q", "a=b", true],
      ["flag", "", true],
    ]);
  });

  it("keeps the raw text without decoding", () => {
    expect(view(reconcileParams([], "/s?q=a%20b&r=a+b"))).toEqual([
      ["q", "a%20b", true],
      ["r", "a+b", true],
    ]);
  });

  it("returns the same row objects when rows already match the path", () => {
    const rows = [row("1", "a", "1"), row("2", "b", "2")];
    const out = reconcileParams(rows, "/x?a=1&b=2");
    expect(out[0]).toBe(rows[0]);
    expect(out[1]).toBe(rows[1]);
  });

  it("lets the path win and keeps the row id", () => {
    const out = reconcileParams([row("1", "a", "1")], "/x?a=9");
    expect(out).toEqual([row("1", "a", "9")]);
  });

  it("drops rows the path no longer has", () => {
    const out = reconcileParams([row("1", "a", "1"), row("2", "b", "2")], "/x?a=1");
    expect(out).toEqual([row("1", "a", "1")]);
  });

  it("keeps disabled rows where they are", () => {
    const rows = [row("1", "a", "1"), row("2", "off", "x", false), row("3", "b", "2")];
    const out = reconcileParams(rows, "/x?a=1&b=3");
    expect(view(out)).toEqual([
      ["a", "1", true],
      ["off", "x", false],
      ["b", "3", true],
    ]);
  });

  it("adds new pairs before trailing empty rows", () => {
    const rows = [row("1", "a", "1"), row("2", "", "")];
    const out = reconcileParams(rows, "/x?a=1&b=2");
    expect(view(out)).toEqual([
      ["a", "1", true],
      ["b", "2", true],
      ["", "", true],
    ]);
    expect(out[2]).toBe(rows[1]);
  });

  it("keeps what was typed in a row when the path holds its escaped form", () => {
    const rows = [row("1", "a&b", "x#y")];
    expect(reconcileParams(rows, "/x?a%26b=x%23y")[0]).toBe(rows[0]);
  });

  it("treats key and key= as the same row", () => {
    const rows = [row("1", "flag", "")];
    expect(reconcileParams(rows, "/x?flag")[0]).toBe(rows[0]);
    expect(reconcileParams(rows, "/x?flag=")[0]).toBe(rows[0]);
  });
});

describe("editParam", () => {
  it("rewrites only the edited pair", () => {
    const rows = reconcileParams([], "/s?q=a+b&page=1&r=a%20b#top");
    const out = editParam("/s?q=a+b&page=1&r=a%20b#top", rows, rows[1].id, { value: "2" });
    expect(out.path).toBe("/s?q=a+b&page=2&r=a%20b#top");
    expect(view(out.params)[1]).toEqual(["page", "2", true]);
  });

  it("adds a pair when an empty row gets a key", () => {
    const rows = reconcileParams([], ":3000/users");
    const out = editParam(":3000/users", rows, rows[0].id, { key: "page" });
    expect(out.path).toBe(":3000/users?page=");
  });

  it("removes the pair when the row is emptied, and the ? with the last one", () => {
    const rows = reconcileParams([], ":3000/users?p=");
    const out = editParam(":3000/users?p=", rows, rows[0].id, { key: "" });
    expect(out.path).toBe(":3000/users");
  });

  it("takes a pair out when unchecked and puts it back in place when checked", () => {
    const path = "/x?a=1&b=2&c=3";
    const rows = reconcileParams([], path);
    const off = editParam(path, rows, rows[1].id, { enabled: false });
    expect(off.path).toBe("/x?a=1&c=3");
    expect(view(off.params)[1]).toEqual(["b", "2", false]);

    const on = editParam(off.path, off.params, rows[1].id, { enabled: true });
    expect(on.path).toBe(path);
  });

  it("escapes the characters that would split a pair", () => {
    const rows = reconcileParams([], "/x?k=v");
    const a = editParam("/x?k=v", rows, rows[0].id, { value: "a&b#c=d" });
    expect(a.path).toBe("/x?k=a%26b%23c=d");
    const b = editParam(a.path, a.params, rows[0].id, { key: "k=1&2" });
    expect(b.path).toBe("/x?k%3D1%262=a%26b%23c=d");
    // 行には打ったままの文字が残り、揃え直しても変わらない。
    expect(view(reconcileParams(b.params, b.path))).toEqual([["k=1&2", "a&b#c=d", true]]);
  });

  it("keeps a bare key bare while only the key changes", () => {
    const rows = reconcileParams([], "/x?debug");
    const out = editParam("/x?debug", rows, rows[0].id, { key: "trace" });
    expect(out.path).toBe("/x?trace");
  });

  it("keeps key= once a value was cleared", () => {
    const rows = reconcileParams([], "/x?a=1");
    const out = editParam("/x?a=1", rows, rows[0].id, { value: "" });
    expect(out.path).toBe("/x?a=");
  });

  it("does not touch the path when a disabled row is edited", () => {
    const path = "/x?a=1&&b=2";
    const rows = [...reconcileParams([], path), row("off", "c", "3", false)];
    const out = editParam(path, rows, "off", { value: "4" });
    expect(out.path).toBe(path);
    expect(view(out.params)[2]).toEqual(["c", "4", false]);
  });

  it("stays in step with the path over a run of edits", () => {
    let path = ":3000/users";
    let rows = reconcileParams(undefined, path);
    const apply = (id: string, patch: Partial<HeaderRow>) => {
      const next = editParam(path, rows, id, patch);
      path = next.path;
      // 画面と同じく、編集のたびにパスと揃え直す。揃っていれば行は変わらないはず。
      rows = reconcileParams(next.params, path);
      expect(rows).toEqual(next.params);
    };
    const first = rows[0].id;
    apply(first, { key: "page" });
    apply(first, { value: "2" });
    rows = [...rows, row("second", "", "")];
    apply("second", { key: "limit" });
    apply("second", { value: "20" });
    apply(first, { enabled: false });
    expect(path).toBe(":3000/users?limit=20");
    apply(first, { enabled: true });
    expect(path).toBe(":3000/users?page=2&limit=20");
  });

  it("returns the input unchanged for an unknown id", () => {
    const rows = reconcileParams([], "/x?a=1");
    expect(editParam("/x?a=1", rows, "nope", { value: "2" })).toEqual({
      path: "/x?a=1",
      params: rows,
    });
  });
});

describe("removeParam", () => {
  it("removes the row and its pair", () => {
    const path = "/x?a=1&b=2&c=3#top";
    const rows = reconcileParams([], path);
    const out = removeParam(path, rows, rows[1].id);
    expect(out.path).toBe("/x?a=1&c=3#top");
    expect(view(out.params)).toEqual([
      ["a", "1", true],
      ["c", "3", true],
    ]);
  });

  it("leaves the path alone when the row had no pair", () => {
    const path = "/x?a=1";
    const rows = [...reconcileParams([], path), row("off", "b", "2", false)];
    const out = removeParam(path, rows, "off");
    expect(out.path).toBe(path);
    expect(out.params).toHaveLength(1);
  });

  it("puts back one empty row when the last row is removed", () => {
    const rows = reconcileParams([], "/x?a=1");
    const out = removeParam("/x?a=1", rows, rows[0].id);
    expect(out.path).toBe("/x");
    expect(view(out.params)).toEqual([["", "", true]]);
  });
});
