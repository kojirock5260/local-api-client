import { describe, expect, it } from "vitest";
import { childRange, PREVIEW_LIMIT, previewRange, previewText } from "../../src/domain/preview";

describe("previewText", () => {
  it("returns short text whole", () => {
    expect(previewText("abc")).toEqual({ shown: "abc", hidden: 0 });
    expect(previewText("")).toEqual({ shown: "", hidden: 0 });
  });

  it("does not cut at exactly the limit", () => {
    const text = "x".repeat(PREVIEW_LIMIT);
    expect(previewText(text).hidden).toBe(0);
  });

  it("cuts over the limit and counts what is hidden", () => {
    const { shown, hidden } = previewText("abcdef", 4);
    expect(shown).toBe("abcd");
    expect(hidden).toBe(2);
  });
});

describe("previewRange", () => {
  it("shows everything when the text fits", () => {
    expect(previewRange(5, null, 10)).toEqual({ from: 0, to: 5 });
    expect(previewRange(10, { start: 8, end: 9 }, 10)).toEqual({ from: 0, to: 10 });
  });

  it("starts from the top without a focus", () => {
    expect(previewRange(35, null, 10)).toEqual({ from: 0, to: 10 });
  });

  it("keeps the first page while the focus is inside it", () => {
    expect(previewRange(35, { start: 3, end: 5 }, 10)).toEqual({ from: 0, to: 10 });
  });

  it("moves to the page that holds the focus", () => {
    expect(previewRange(35, { start: 12, end: 14 }, 10)).toEqual({ from: 10, to: 20 });
    // 同じ区切りの中なら範囲は変わらない。描き直しを避けるための性質。
    expect(previewRange(35, { start: 18, end: 20 }, 10)).toEqual({ from: 10, to: 20 });
  });

  it("extends the page when the focus crosses its end", () => {
    expect(previewRange(35, { start: 19, end: 22 }, 10)).toEqual({ from: 10, to: 22 });
  });

  it("pulls the last page back so it is not a short tail", () => {
    expect(previewRange(35, { start: 33, end: 35 }, 10)).toEqual({ from: 25, to: 35 });
  });
});

describe("childRange", () => {
  it("returns the page that holds the index", () => {
    expect(childRange(0, 200)).toEqual({ from: 0, to: 200 });
    expect(childRange(199, 200)).toEqual({ from: 0, to: 200 });
    expect(childRange(200, 200)).toEqual({ from: 200, to: 400 });
    expect(childRange(40_123, 200)).toEqual({ from: 40_000, to: 40_200 });
  });

  it("treats a missing index as the first page", () => {
    expect(childRange(-1, 200)).toEqual({ from: 0, to: 200 });
  });
});
