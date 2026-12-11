import { describe, expect, it } from "vitest";
import {
  findInJson,
  findInText,
  leafLabel,
  MATCH_LIMIT,
  splitByMatches,
  stepMatch,
} from "../../src/domain/search";

describe("findInText", () => {
  it("finds every occurrence with its position", () => {
    expect(findInText("abc abc", "bc")).toEqual({ starts: [1, 5], length: 2, capped: false });
  });

  it("returns nothing for an empty query", () => {
    expect(findInText("abc", "")).toEqual({ starts: [], length: 0, capped: false });
  });

  it("returns nothing when there is no match", () => {
    expect(findInText("abc", "x").starts).toEqual([]);
  });

  it("ignores case", () => {
    expect(findInText("Token TOKEN token", "token").starts).toEqual([0, 6, 12]);
    expect(findInText("token", "TOKEN").starts).toEqual([0]);
  });

  it("treats regex symbols as plain characters", () => {
    expect(findInText("a.c abc", "a.c").starts).toEqual([0]);
    expect(findInText('{"a": [1]}', "[1]").starts).toEqual([6]);
    expect(findInText("x (y) $z ^ a|b \\ ?*+", "(y) $z ^ a|b \\ ?*+").starts).toEqual([2]);
  });

  it("does not count overlapping matches", () => {
    expect(findInText("aaaa", "aa").starts).toEqual([0, 2]);
  });

  it("finds text across line breaks and in Japanese", () => {
    expect(findInText("一行目\n二行目の名前", "名前").starts).toEqual([8]);
    expect(findInText("a\nb", "a\nb").starts).toEqual([0]);
  });

  it("keeps positions right after a character whose lowercase is longer", () => {
    // 「İ」は小文字にすると 2 文字になる。小文字同士で比べる実装だと、ここから後ろがずれる。
    const text = "İİ token";
    const { starts, length } = findInText(text, "TOKEN");
    expect(text.slice(starts[0], starts[0] + length)).toBe("token");
  });

  it("finds characters outside the basic plane", () => {
    const text = "a😀b😀";
    const { starts, length } = findInText(text, "😀");
    expect(starts).toEqual([1, 4]);
    expect(length).toBe(2);
  });

  it("stops at the limit and says there is more", () => {
    const result = findInText("aaaaa", "a", 3);
    expect(result.starts).toEqual([0, 1, 2]);
    expect(result.capped).toBe(true);
  });

  it("is not capped at exactly the limit", () => {
    expect(findInText("aaa", "a", 3)).toEqual({ starts: [0, 1, 2], length: 1, capped: false });
  });

  it("uses MATCH_LIMIT by default", () => {
    const result = findInText("a".repeat(MATCH_LIMIT + 5), "a");
    expect(result.starts.length).toBe(MATCH_LIMIT);
    expect(result.capped).toBe(true);
  });
});

describe("splitByMatches", () => {
  /**
   * 切り分けた結果を、読みやすい形に直す。一致は `[番号:文字]` と書く。
   *
   * @param text 本文
   * @param query 検索語
   * @param from 範囲の始まり
   * @param to 範囲の終わり
   * @returns 断片をつなげた文字列
   */
  function show(text: string, query: string, from = 0, to = text.length): string {
    return splitByMatches(text, from, to, findInText(text, query))
      .map((p) => (p.match === null ? p.text : `[${p.match}:${p.text}]`))
      .join("");
  }

  it("marks matches and keeps the rest", () => {
    expect(show("abc abc", "bc")).toBe("a[0:bc] a[1:bc]");
  });

  it("keeps the original case of the text", () => {
    expect(show("Token", "token")).toBe("[0:Token]");
  });

  it("returns one plain part when nothing matches", () => {
    expect(splitByMatches("abc", 0, 3, findInText("abc", "x"))).toEqual([
      { text: "abc", match: null },
    ]);
  });

  it("handles matches at both ends and next to each other", () => {
    expect(show("aab", "a")).toBe("[0:a][1:a]b");
    expect(show("baa", "a")).toBe("b[0:a][1:a]");
  });

  it("numbers matches by their place in the whole text, not in the range", () => {
    expect(show("ab ab ab", "ab", 3, 8)).toBe("[1:ab] [2:ab]");
  });

  it("joins back to the slice of the text", () => {
    const text = "one two one two one";
    const parts = splitByMatches(text, 2, 17, findInText(text, "one"));
    expect(parts.map((p) => p.text).join("")).toBe(text.slice(2, 17));
  });

  it("leaves a match that crosses the range unmarked", () => {
    // 範囲の頭で切れている一致と、末尾で切れている一致。どちらも印を付けない。
    expect(show("abcabcabc", "abc", 1, 8)).toBe("bc[1:abc]ab");
  });

  it("returns nothing for an empty range", () => {
    expect(splitByMatches("abc", 2, 2, findInText("abc", "b"))).toEqual([]);
  });
});

describe("findInJson", () => {
  it("finds keys and values in display order", () => {
    const value = { name: "Sato", items: [{ name: "pen" }, { title: "name tag" }] };
    expect(findInJson(value, "name").matches).toEqual([
      { path: ["name"], on: "key" },
      { path: ["items", "0", "name"], on: "key" },
      { path: ["items", "1", "title"], on: "value" },
    ]);
  });

  it("reports the key before the value on the same row", () => {
    expect(findInJson({ token: "token-1" }, "token").matches).toEqual([
      { path: ["token"], on: "key" },
      { path: ["token"], on: "value" },
    ]);
  });

  it("matches the key of an object or array as well", () => {
    expect(findInJson({ users: [], user: {} }, "user").matches).toEqual([
      { path: ["users"], on: "key" },
      { path: ["user"], on: "key" },
    ]);
  });

  it("does not match array indexes", () => {
    expect(findInJson(["a", "b"], "0").matches).toEqual([]);
    expect(findInJson({ list: [10] }, "0").matches).toEqual([{ path: ["list", "0"], on: "value" }]);
  });

  it("matches numbers, booleans and null as they are shown", () => {
    const value = { a: 1200, b: true, c: null, d: false };
    expect(findInJson(value, "20").matches).toEqual([{ path: ["a"], on: "value" }]);
    expect(findInJson(value, "tru").matches).toEqual([{ path: ["b"], on: "value" }]);
    expect(findInJson(value, "null").matches).toEqual([{ path: ["c"], on: "value" }]);
  });

  it("counts a value once however many times the query appears in it", () => {
    expect(findInJson({ a: "xx xx xx" }, "xx").matches).toHaveLength(1);
  });

  it("ignores case and treats regex symbols as plain characters", () => {
    expect(findInJson({ Email: "A@B.C" }, "email").matches).toHaveLength(1);
    expect(findInJson({ a: "a.c", b: "abc" }, "a.c").matches).toEqual([
      { path: ["a"], on: "value" },
    ]);
  });

  it("gives an empty path for a root that is a leaf", () => {
    expect(findInJson("hello", "ell").matches).toEqual([{ path: [], on: "value" }]);
  });

  it("returns nothing for an empty query", () => {
    expect(findInJson({ a: 1 }, "")).toEqual({ matches: [], capped: false });
  });

  it("stops at the limit and says there is more", () => {
    const result = findInJson(["a", "a", "a", "a"], "a", 2);
    expect(result.matches).toEqual([
      { path: ["0"], on: "value" },
      { path: ["1"], on: "value" },
    ]);
    expect(result.capped).toBe(true);
  });

  it("is not capped at exactly the limit", () => {
    expect(findInJson(["a", "a"], "a", 2).capped).toBe(false);
  });

  it("walks a very deep value without running out of stack", () => {
    let value: unknown = "needle";
    for (let i = 0; i < 20_000; i++) value = [value];
    const { matches } = findInJson(value, "needle");
    expect(matches).toHaveLength(1);
    expect(matches[0].path).toHaveLength(20_000);
  });

  it("finds a value far down a long array", () => {
    const value = Array.from({ length: 50_000 }, (_, i) => ({ id: i }));
    expect(findInJson(value, "49999").matches).toEqual([{ path: ["49999", "id"], on: "value" }]);
  });
});

describe("leafLabel", () => {
  it("shows strings without quotes and other values as written", () => {
    expect(leafLabel("abc")).toBe("abc");
    expect(leafLabel(12.5)).toBe("12.5");
    expect(leafLabel(true)).toBe("true");
    expect(leafLabel(null)).toBe("null");
  });
});

describe("stepMatch", () => {
  it("moves forward and back", () => {
    expect(stepMatch(0, 3, 1)).toBe(1);
    expect(stepMatch(2, 3, -1)).toBe(1);
  });

  it("wraps around at both ends", () => {
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
  });

  it("stays at zero when there is nothing to step through", () => {
    expect(stepMatch(0, 0, 1)).toBe(0);
    expect(stepMatch(0, 0, -1)).toBe(0);
  });

  it("stays on the only match", () => {
    expect(stepMatch(0, 1, 1)).toBe(0);
  });
});
