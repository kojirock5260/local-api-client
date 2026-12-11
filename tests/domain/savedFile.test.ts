import { describe, expect, it } from "vitest";
import { emptyDraft } from "../../src/domain/request";
import { type SavedRequest, upsertSaved } from "../../src/domain/saved";
import { mergeSaved, parseSavedFile, serializeSaved } from "../../src/domain/savedFile";

function make(name: string, group?: string): SavedRequest[] {
  return upsertSaved([], emptyDraft(), name, group);
}

describe("serialize / parse round trip", () => {
  it("survives a round trip", () => {
    const items = make("users", "project-a");
    const parsed = parseSavedFile(serializeSaved(items));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe("users");
    expect(parsed[0].group).toBe("project-a");
    expect(parsed[0].origin).toBe("http://localhost");
  });

  it("keeps the form mode and the cookie flag across a round trip", () => {
    const items = upsertSaved([], { ...emptyDraft(), bodyMode: "form", cookies: true }, "login");
    const parsed = parseSavedFile(serializeSaved(items));
    expect(parsed[0].bodyMode).toBe("form");
    expect(parsed[0].cookies).toBe(true);
  });

  it("turns a non-boolean cookie flag off", () => {
    const items = make("x");
    const file = JSON.parse(serializeSaved(items));
    file.saved[0].cookies = "yes";
    expect(parseSavedFile(JSON.stringify(file))[0].cookies).toBe(false);
  });

  it("keeps param rows, including unchecked ones, across a round trip", () => {
    const draft = {
      ...emptyDraft(),
      path: ":3000/users?page=2",
      params: [
        { id: "1", key: "page", value: "2", enabled: true },
        { id: "2", key: "debug", value: "1", enabled: false },
      ],
    };
    const parsed = parseSavedFile(serializeSaved(upsertSaved([], draft, "list")));
    expect(parsed[0].path).toBe(":3000/users?page=2");
    expect(parsed[0].params.map((r) => [r.key, r.value, r.enabled])).toEqual([
      ["page", "2", true],
      ["debug", "1", false],
    ]);
    expect(parsed[0].params[0].id).not.toBe("1");
  });

  it("reads files written before 1.1, which have no param rows", () => {
    const file = JSON.parse(serializeSaved(make("x")));
    delete file.saved[0].params;
    expect(parseSavedFile(JSON.stringify(file))[0].params).toHaveLength(1);
  });

  it("drops malformed param rows", () => {
    const file = JSON.parse(serializeSaved(make("x")));
    file.saved[0].params = [{ key: "ok", value: "1" }, { key: 1, value: "2" }, null];
    const parsed = parseSavedFile(JSON.stringify(file));
    expect(parsed[0].params.map((r) => r.key)).toEqual(["ok"]);
  });

  it("rejects non-JSON", () => {
    expect(() => parseSavedFile("not json")).toThrow(/valid JSON/);
  });

  it("rejects files from other apps", () => {
    expect(() => parseSavedFile('{"app":"other","saved":[]}')).toThrow(/export file/);
  });

  it("rejects entries with a non-localhost origin", () => {
    const items = make("evil");
    const text = serializeSaved(items).replace("http://localhost", "http://evil.com");
    expect(() => parseSavedFile(text)).toThrow(/localhost/);
  });

  it("regenerates ids and drops malformed headers", () => {
    const items = make("x");
    const file = JSON.parse(serializeSaved(items));
    file.saved[0].headers = [{ key: "Ok", value: "1" }, { broken: true }, "junk"];
    const parsed = parseSavedFile(JSON.stringify(file));
    expect(parsed[0].headers).toHaveLength(1);
    expect(parsed[0].headers[0].key).toBe("Ok");
    expect(parsed[0].id).not.toBe(items[0].id);
  });
});

describe("mergeSaved", () => {
  it("adds new entries and overwrites same group+name, keeping local id", () => {
    const current = make("users", "a");
    const incoming = [...make("users", "a"), ...make("orders", "a")];
    const { items, added, updated } = mergeSaved(current, incoming);
    expect(added).toBe(1);
    expect(updated).toBe(1);
    expect(items).toHaveLength(2);
    const users = items.find((s) => s.name === "users")!;
    expect(users.id).toBe(current[0].id);
  });

  it("respects the limit", () => {
    const current = make("a");
    const incoming = [...make("b"), ...make("c")];
    const { items, dropped } = mergeSaved(current, incoming, { limit: 2 });
    expect(items).toHaveLength(2);
    expect(dropped).toBe(1);
  });

  it("reports nothing dropped while within the limit", () => {
    expect(mergeSaved(make("a"), make("b"), { limit: 2 }).dropped).toBe(0);
    // 上書きは件数が増えないので、上限いっぱいでも落ちない。
    expect(mergeSaved(make("a"), make("a"), { limit: 1 }).dropped).toBe(0);
  });
});
