import { editParam, reconcileParams } from "./params";
import { type Draft, emptyDraft, type HeaderRow, METHODS, type Method, newHeader } from "./request";

/**
 * OpenAPI / Swagger の仕様（JSON）から、エンドポイントの一覧と、
 * それぞれをエディタに読み込むための雛形を作る関数群。
 *
 * 仕様は開発中のサーバーが返すものなので、中身は信用しない前提で読む。
 * 型が合わない項目は黙って飛ばし、読めた分だけを返す。1 か所の書き損じで
 * 一覧全体が出なくなると、原因を探す手がかりも無くなるため。
 *
 * YAML は読まない。読むにはパーサーを持ち込む必要があり、依存を増やさない方針に反する。
 * FastAPI・NestJS・Spring・ASP.NET はどれも JSON の仕様を配っているので、実用上は困らない。
 */

/** クエリ・ヘッダー・フォームの 1 項目。 */
export type ApiParam = {
  name: string;
  /** 仕様に例や既定値があればその文字列。無ければ空文字 */
  value: string;
  /** 必須なら true。読み込んだときに行のチェックを入れるかどうかに使う */
  required: boolean;
};

/**
 * リクエストボディの雛形。
 * - `json` … raw モードに入れる、整形済みの JSON
 * - `form` … form モードの行
 */
export type ApiBody = { kind: "json"; text: string } | { kind: "form"; fields: ApiParam[] };

/** 仕様から取り出した 1 件のエンドポイント。 */
export type ApiEndpoint = {
  method: Method;
  /** ベースパスを前に付けたあとのパス。`/api/users/{id}` のように波括弧のまま持つ */
  path: string;
  /** 一覧に出す 1 行の説明。無ければ空文字 */
  summary: string;
  /** グループ分けに使うタグ。複数あっても先頭だけ。無ければ項目ごと持たない */
  tag?: string;
  deprecated: boolean;
  query: ApiParam[];
  /** `in: header` のパラメータと、セキュリティ定義から作ったヘッダー */
  headers: ApiParam[];
  /** ボディの雛形。ボディが無い、または作れない形式（multipart など）なら null */
  body: ApiBody | null;
};

/** 仕様 1 つぶんの読み取り結果。そのままストレージに保存できるよう、素の値だけで出来ている。 */
export type ApiSpec = {
  title: string;
  version: string;
  endpoints: ApiEndpoint[];
  /** 一覧に入れなかったエンドポイントの数。上限を超えた分と、パスが不正だった分 */
  dropped: number;
};

/**
 * 一覧に入れるエンドポイントの上限。これを超えた分は捨てて {@link ApiSpec.dropped} に数える。
 * 狭いパネルに数千行を並べても探せないうえ、保存する量も膨らむため。
 */
export const ENDPOINT_LIMIT = 500;

/** ボディの雛形 1 つの上限（文字数）。巨大な example を抱えた仕様で、エディタが重くならないようにする。 */
export const BODY_SAMPLE_LIMIT = 20_000;

/**
 * 仕様全体で持つボディの雛形の上限（文字数の合計）。超えた分のエンドポイントは雛形なしにする。
 *
 * 1 件ずつの上限だけだと、最悪で 500 件 × 20,000 文字 = 10MB になり、
 * `chrome.storage.local` の容量（10MB）を仕様だけで使い切ってしまう。
 */
export const BODY_TOTAL_LIMIT = 2_000_000;

/** 雛形でオブジェクトや配列を入れ子にする深さの上限。 */
const DEPTH_LIMIT = 8;

/**
 * 雛形が大きくなりすぎたときに、順に試す深さ。
 *
 * 互いに参照し合う大きなモデルは、8 段まで開くと数万文字になる。そこで諦めて雛形なしに
 * するより、浅くしてでも「一番上にどんなキーがあるか」を見せたほうが書き始めやすい。
 */
const DEPTH_STEPS = [DEPTH_LIMIT, 3, 1];

/** 再帰そのものの深さの上限。参照や allOf の連鎖は入れ子の深さに数えないので、別に止める。 */
const LEVEL_LIMIT = 64;

/** 雛形 1 つを作るあいだに辿ってよいスキーマの数。プロパティが膨大な仕様で固まらないようにする。 */
const NODE_LIMIT = 2_000;

/** `$ref` を続けて辿る回数の上限。参照が輪になっていても止まるようにする。 */
const REF_HOPS = 16;

/** 一覧に出す説明の上限（文字数）。 */
const SUMMARY_LIMIT = 200;

/** JSON のオブジェクト。配列と null は含まない。 */
type Json = Record<string, unknown>;

/**
 * 「値が書かれていない」ことを表す目印。
 * 例や既定値には null も書けるので、null や undefined を「無い」の意味には使えない。
 */
const NONE = Symbol("none");

/**
 * 値が JSON のオブジェクトかどうか。
 *
 * @param v 調べる値
 * @returns 配列でも null でもないオブジェクトなら true
 */
function isObj(v: unknown): v is Json {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * オブジェクトがそのキーを自分で持っているかどうか。
 * `in` で調べると `toString` のような継承したものまで「ある」ことになるため。
 *
 * `Object.hasOwn` を使わないのは、tsconfig の lib（ES2020）に無いから。
 *
 * @param o 調べるオブジェクト
 * @param key キー名
 * @returns 自前のプロパティとして持っていれば true
 */
function has(o: Json, key: string): boolean {
  return Object.getOwnPropertyDescriptor(o, key) !== undefined;
}

/**
 * 文字列ならそのまま、そうでなければ空文字にする。
 *
 * @param v 調べる値
 * @returns 文字列
 */
function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/**
 * 仕様の中を指す参照（`#/components/schemas/User` の形）を 1 回だけ辿る。
 *
 * 辿るのは同じ文書の中だけ。別ファイルや URL への参照は、取りに行くと
 * 「ユーザーが送ったリクエスト以外は飛ばない」という約束が崩れるので扱わない。
 *
 * @param root 仕様の全体
 * @param ref `$ref` の値
 * @returns 指している値。文書の外を指している、または辿れなければ undefined
 */
function lookup(root: Json, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // パーセントエンコードとして壊れているなら、書かれたままの文字で探す。
    }
    // JSON Pointer の決まりで、キーの中の `/` は `~1`、`~` は `~0` と書かれている。
    seg = seg.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      cur = /^\d+$/.test(seg) ? cur[Number(seg)] : undefined;
    } else if (isObj(cur) && has(cur, seg)) {
      cur = cur[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * `$ref` であれば参照先に置き換える。参照先がまた `$ref` なら続けて辿る。
 *
 * @param root 仕様の全体
 * @param v パラメータやリクエストボディなど、`$ref` で書かれているかもしれない値
 * @returns 参照を辿りきった値。`$ref` でなければ `v` そのもの。辿れなければ undefined
 */
function deref(root: Json, v: unknown): unknown {
  let cur = v;
  for (let i = 0; i < REF_HOPS; i++) {
    if (!isObj(cur) || typeof cur.$ref !== "string") return cur;
    cur = lookup(root, cur.$ref);
  }
  return undefined;
}

/**
 * スキーマに直接書かれた値を取り出す。
 *
 * 優先するのは、書いた人が「これを入れてほしい」と示したものから順。
 * `examples` は OpenAPI 3.1（JSON Schema）の配列の書き方。
 *
 * @param schema スキーマ
 * @returns 書かれていた値。どれも無ければ {@link NONE}
 */
function explicit(schema: Json): unknown {
  if (has(schema, "example")) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
  if (has(schema, "default")) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (has(schema, "const")) return schema.const;
  return NONE;
}

/**
 * 例として書かれた値を、行の入力欄に入れる文字列にする。
 *
 * @param v 仕様に書かれていた値
 * @returns 文字列。null と undefined は空文字。単純な値の配列は `,` でつなぎ、それ以外は JSON にする
 */
function toText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) {
    return v.map(toText).join(",");
  }
  return JSON.stringify(v);
}

/** 雛形を作るあいだ持ち回る状態。 */
type Ctx = {
  root: Json;
  /** いま辿っている途中の参照先。同じものにもう一度入ろうとしたら循環している */
  stack: unknown[];
  /** あと何個のスキーマを辿ってよいか */
  nodes: number;
  /** いまの再帰の深さ */
  level: number;
  /** オブジェクトと配列を開く深さの上限 */
  depthLimit: number;
  /** 辿る数や再帰の上限に当たって、途中で打ち切ったら true */
  cut: boolean;
};

/**
 * 雛形作りの状態を新しく用意する。
 *
 * @param root 仕様の全体
 * @param depthLimit オブジェクトと配列を開く深さの上限。省略時は {@link DEPTH_LIMIT}
 * @returns まだ何も辿っていない状態
 */
function newCtx(root: Json, depthLimit: number = DEPTH_LIMIT): Ctx {
  return { root, stack: [], nodes: NODE_LIMIT, level: 0, depthLimit, cut: false };
}

/** オブジェクトとして読んだスキーマ。allOf などで分かれて書かれたものを 1 つに合わせた形。 */
type Shape = { props: Map<string, unknown>; required: Set<string> };

/**
 * `{ "type": "null" }` だけのスキーマかどうか。
 * `anyOf: [{...}, {"type": "null"}]` は「省略可」を表す定番の書き方で、
 * 雛形として欲しいのは null ではないほうなので、見分けるために使う。
 *
 * @param schema 調べるスキーマ
 * @returns null しか取らないスキーマなら true
 */
function isNullSchema(schema: unknown): boolean {
  return isObj(schema) && schema.type === "null";
}

/**
 * スキーマのプロパティと必須の一覧を集める。
 *
 * `allOf` は全部を合わせ、`oneOf` と `anyOf` は null でない先頭だけを使う。
 * どれか 1 つを選ぶ書き方なので、全部を混ぜると実在しない形になるため。
 * あとから出てきた同名のプロパティが勝つ。
 *
 * @param ctx 持ち回る状態
 * @param schema 読むスキーマ
 * @param out 集めた結果を足していく先
 * @param level 再帰の深さ。{@link LEVEL_LIMIT} で打ち切る
 */
function collectShape(ctx: Ctx, schema: unknown, out: Shape, level: number): void {
  if (!isObj(schema)) return;
  if (level >= LEVEL_LIMIT || ctx.nodes <= 0) {
    ctx.cut = true;
    return;
  }
  ctx.nodes--;

  if (typeof schema.$ref === "string") {
    const target = lookup(ctx.root, schema.$ref);
    if (!isObj(target) || ctx.stack.includes(target)) return;
    ctx.stack.push(target);
    collectShape(ctx, target, out, level + 1);
    ctx.stack.pop();
    return;
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) collectShape(ctx, sub, out, level + 1);
  }
  for (const key of ["oneOf", "anyOf"]) {
    const list = schema[key];
    if (!Array.isArray(list)) continue;
    const first = list.find((sub) => !isNullSchema(sub));
    if (first !== undefined) collectShape(ctx, first, out, level + 1);
  }
  if (isObj(schema.properties)) {
    for (const name of Object.keys(schema.properties)) out.props.set(name, schema.properties[name]);
  }
  if (Array.isArray(schema.required)) {
    for (const name of schema.required) if (typeof name === "string") out.required.add(name);
  }
}

/**
 * スキーマをオブジェクトとして読む。
 *
 * @param ctx 持ち回る状態
 * @param schema 読むスキーマ
 * @returns プロパティと必須の一覧。オブジェクトでなければどちらも空
 */
function shapeOf(ctx: Ctx, schema: unknown): Shape {
  const out: Shape = { props: new Map(), required: new Set() };
  collectShape(ctx, schema, out, ctx.level);
  return out;
}

/**
 * プロパティが読み取り専用かどうか。サーバーが決める値（id や作成日時）なので、
 * 送る側の雛形には入れない。
 *
 * @param root 仕様の全体
 * @param schema プロパティのスキーマ
 * @returns `readOnly: true` なら true。`$ref` の先に書かれていても拾う
 */
function isReadOnly(root: Json, schema: unknown): boolean {
  if (isObj(schema) && schema.readOnly === true) return true;
  const target = deref(root, schema);
  return isObj(target) && target.readOnly === true;
}

/**
 * スキーマの型名を決める。
 *
 * OpenAPI 3.1 では `["string", "null"]` のように配列で書けるので、null でない先頭を使う。
 * 型が書かれていなくても `items` があれば配列とみなす。
 *
 * @param schema スキーマ
 * @returns 型名。手がかりが無ければ undefined
 */
function typeName(schema: Json): string | undefined {
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.type)) {
    const names = schema.type.filter((t): t is string => typeof t === "string");
    return names.find((t) => t !== "null") ?? names[0];
  }
  return has(schema, "items") ? "array" : undefined;
}

/**
 * スキーマに合う値を 1 つ作る。作れないとき（循環・上限・手がかりなし）は undefined を返す。
 *
 * 再帰の深さと辿った数をここで数え、実際の組み立ては {@link build} に任せる。
 *
 * @param ctx 持ち回る状態
 * @param schema スキーマ
 * @param depth オブジェクトと配列の入れ子の深さ。ルートが 0
 * @returns JSON にできる値。作れなければ undefined
 */
function sample(ctx: Ctx, schema: unknown, depth: number): unknown {
  if (ctx.level >= LEVEL_LIMIT || ctx.nodes <= 0) {
    ctx.cut = true;
    return undefined;
  }
  ctx.level++;
  ctx.nodes--;
  const out = build(ctx, schema, depth);
  ctx.level--;
  return out;
}

/**
 * {@link sample} の本体。
 *
 * 文字列は空、数値は 0、真偽値は false を置く。それらしい値を作り込まないのは、
 * 雛形の役目が「どんなキーがあるか」を見せることで、値は結局ユーザーが書き直すため。
 *
 * @param ctx 持ち回る状態
 * @param schema スキーマ
 * @param depth 入れ子の深さ
 * @returns JSON にできる値。作れなければ undefined
 */
function build(ctx: Ctx, schema: unknown, depth: number): unknown {
  if (!isObj(schema)) return undefined;

  if (typeof schema.$ref === "string") {
    const target = lookup(ctx.root, schema.$ref);
    // 自分自身を含む型（木構造のノードなど）は、2 周目に入る手前で止める。
    if (!isObj(target) || ctx.stack.includes(target)) return undefined;
    ctx.stack.push(target);
    const out = sample(ctx, target, depth);
    ctx.stack.pop();
    return out;
  }

  const given = explicit(schema);
  if (given !== NONE) return given;

  const type = typeName(schema);
  switch (type) {
    case "string":
      return "";
    case "integer":
    case "number":
      return 0;
    case "boolean":
      return false;
    case "null":
      return null;
    case "array": {
      if (depth >= ctx.depthLimit) return [];
      const item = sample(ctx, schema.items, depth + 1);
      return item === undefined ? [] : [item];
    }
  }
  if (type !== undefined && type !== "object") return undefined;

  const shape = shapeOf(ctx, schema);
  if (shape.props.size > 0) {
    if (depth >= ctx.depthLimit) return {};
    const entries: [string, unknown][] = [];
    for (const [name, sub] of shape.props) {
      if (isReadOnly(ctx.root, sub)) continue;
      const value = sample(ctx, sub, depth + 1);
      // 作れなかったプロパティも、キーがあること自体は見せたいので null で残す。
      entries.push([name, value === undefined ? null : value]);
    }
    // 代入で組み立てると `__proto__` という名前のプロパティがキーにならないので、fromEntries を使う。
    return Object.fromEntries(entries);
  }

  // プロパティとして読めない合成（`allOf: [{ type: "string" }]` や、文字列か null かの anyOf）は、
  // 中身のどれかをそのまま値にする。
  let sawNull = false;
  for (const key of ["allOf", "oneOf", "anyOf"]) {
    const list = schema[key];
    if (!Array.isArray(list)) continue;
    for (const sub of list) {
      const value = sample(ctx, sub, depth);
      if (value === null) sawNull = true;
      else if (value !== undefined) return value;
    }
  }
  if (sawNull) return null;
  return type === "object" ? {} : undefined;
}

/**
 * メディアタイプやパラメータに付いた `examples`（名前付きの例の集まり）から、先頭の値を取り出す。
 *
 * @param root 仕様の全体
 * @param examples `examples` の値
 * @returns 先頭の例の `value`。無ければ {@link NONE}
 */
function firstExample(root: Json, examples: unknown): unknown {
  if (!isObj(examples)) return NONE;
  const name = Object.keys(examples)[0];
  if (name === undefined) return NONE;
  const example = deref(root, examples[name]);
  return isObj(example) && has(example, "value") ? example.value : NONE;
}

/**
 * JSON ボディの雛形を作る。
 *
 * 仕様に例が書かれていればそれを使い、無ければスキーマから作る。
 * スキーマから作ったものが大きすぎるときは、開く深さを浅くして作り直す（{@link DEPTH_STEPS}）。
 * 途中で打ち切られたものも同じ扱いにする。前半だけ深く開いて後半が null、という
 * 片寄った雛形を出さないため。
 *
 * @param root 仕様の全体
 * @param example 仕様に書かれていた例。無ければ {@link NONE}
 * @param schema ボディのスキーマ。例が無いときに、ここから値を作る
 * @returns 整形済みの JSON。どうしても {@link BODY_SAMPLE_LIMIT} に収まらなければ null
 */
function jsonBody(root: Json, example: unknown, schema: unknown): ApiBody | null {
  if (example !== NONE) {
    let value = example;
    if (typeof value === "string") {
      // 例を「JSON を文字列にしたもの」で書いている仕様がある。そのまま JSON にすると
      // 引用符で包まれた 1 つの文字列になってしまうので、中身がオブジェクトや配列なら開いて使う。
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed !== null && typeof parsed === "object") value = parsed;
      } catch {
        // ただの文字列だった。そのまま使う。
      }
    }
    const text = JSON.stringify(value, null, 2);
    return text.length > BODY_SAMPLE_LIMIT ? null : { kind: "json", text };
  }

  for (const depthLimit of DEPTH_STEPS) {
    const ctx = newCtx(root, depthLimit);
    const value = sample(ctx, schema, 0);
    // 何も作れなかったときは、書き始めの足場として空のオブジェクトを置く。
    const text = JSON.stringify(value === undefined ? {} : value, null, 2);
    // 一番浅い段でも打ち切られるのは、1 段にプロパティが数千ある場合。それ以上は浅くできないので、
    // 長さだけで決める。
    const shallowest = depthLimit === DEPTH_STEPS[DEPTH_STEPS.length - 1];
    if (text.length <= BODY_SAMPLE_LIMIT && (!ctx.cut || shallowest)) return { kind: "json", text };
  }
  return null;
}

/**
 * フォームのボディの行を、スキーマのプロパティから作る。
 *
 * @param root 仕様の全体
 * @param schema ボディのスキーマ
 * @returns プロパティを 1 段だけ平らに並べた行。入れ子の値は JSON の文字列になる
 */
function formFields(root: Json, schema: unknown): ApiParam[] {
  const ctx = newCtx(root);
  const shape = shapeOf(ctx, schema);
  const fields: ApiParam[] = [];
  for (const [name, sub] of shape.props) {
    if (isReadOnly(root, sub)) continue;
    fields.push({ name, value: toText(sample(ctx, sub, 1)), required: shape.required.has(name) });
  }
  return fields;
}

/**
 * メディアタイプの名前を、比べやすい形に揃える。
 *
 * @param type `"application/json; charset=utf-8"` のような文字列
 * @returns パラメータを落として小文字にしたもの
 */
function mediaName(type: string): string {
  return type.split(";")[0].trim().toLowerCase();
}

/**
 * JSON を表すメディアタイプかどうか。`application/problem+json` のような派生も含める。
 *
 * @param name {@link mediaName} を通した名前
 * @returns JSON なら true
 */
function isJsonType(name: string): boolean {
  return name === "application/json" || name.endsWith("+json");
}

/** フォームのメディアタイプ。 */
const FORM_TYPE = "application/x-www-form-urlencoded";

/**
 * OpenAPI 3 の `requestBody` からボディの雛形を作る。
 *
 * 複数の形式が書かれていたら JSON を優先する。この拡張で一番扱いやすいのが JSON のため。
 * multipart などは送る手段が無いので、雛形を作らない。
 *
 * @param root 仕様の全体
 * @param op 操作（`get` や `post` の中身）
 * @returns ボディの雛形。無い、または扱えない形式なら null
 */
function bodyV3(root: Json, op: Json): ApiBody | null {
  const requestBody = deref(root, op.requestBody);
  if (!isObj(requestBody) || !isObj(requestBody.content)) return null;
  const content = requestBody.content;
  const types = Object.keys(content);

  const json =
    types.find((t) => mediaName(t) === "application/json") ??
    types.find((t) => isJsonType(mediaName(t)));
  if (json !== undefined) {
    const media = content[json];
    if (!isObj(media)) return jsonBody(root, NONE, undefined);
    const example = has(media, "example") ? media.example : firstExample(root, media.examples);
    return jsonBody(root, example, media.schema);
  }

  const form = types.find((t) => mediaName(t) === FORM_TYPE);
  if (form !== undefined) {
    const media = content[form];
    return { kind: "form", fields: formFields(root, isObj(media) ? media.schema : undefined) };
  }
  return null;
}

/**
 * Swagger 2.0 のパラメータからボディの雛形を作る。
 *
 * Swagger 2.0 では、ボディも `parameters` の中に `in: body` や `in: formData` として書かれる。
 *
 * @param root 仕様の全体
 * @param op 操作
 * @param schema `in: body` のスキーマ。無ければ {@link NONE}
 * @param form `in: formData` の行
 * @param hasFile `in: formData` にファイルが含まれていれば true
 * @returns ボディの雛形。無い、または扱えない形式なら null
 */
function bodyV2(
  root: Json,
  op: Json,
  schema: unknown,
  form: ApiParam[],
  hasFile: boolean,
): ApiBody | null {
  const list = Array.isArray(op.consumes)
    ? op.consumes
    : Array.isArray(root.consumes)
      ? root.consumes
      : [];
  const consumes = list.filter((t): t is string => typeof t === "string").map(mediaName);

  if (schema !== NONE) {
    // JSON 以外（XML など）しか受け付けないと書かれていたら、JSON の雛形は誤解のもとになる。
    if (consumes.length > 0 && !consumes.some(isJsonType)) return null;
    return jsonBody(root, NONE, schema);
  }
  if (form.length > 0) {
    // ファイルは送る手段が無い。multipart しか受け付けない場合も同じ。
    if (hasFile) return null;
    if (consumes.length > 0 && !consumes.includes(FORM_TYPE)) return null;
    return { kind: "form", fields: form };
  }
  return null;
}

/**
 * パラメータの入力欄に入れておく値を決める。
 *
 * ボディの雛形と違い、型から 0 や false を作ることはしない。クエリやヘッダーは
 * 値がそのまま送られるので、仕様に書かれていない値を勝手に入れると意図しない絞り込みになる。
 *
 * @param root 仕様の全体
 * @param param パラメータ
 * @returns 例・既定値・選択肢の先頭の順で最初に見つかったもの。無ければ空文字
 */
function paramValue(root: Json, param: Json): string {
  if (has(param, "example")) return toText(param.example);
  // Swagger 2.0 にはパラメータの例を書く正式な場所が無く、この拡張キーが広く使われている。
  if (has(param, "x-example")) return toText(param["x-example"]);
  const named = firstExample(root, param.examples);
  if (named !== NONE) return toText(named);
  // Swagger 2.0 は、default と enum をパラメータの直下に書く。
  if (has(param, "default")) return toText(param.default);
  if (Array.isArray(param.enum) && param.enum.length > 0) return toText(param.enum[0]);
  const schema = deref(root, param.schema);
  if (isObj(schema)) {
    const given = explicit(schema);
    if (given !== NONE) return toText(given);
  }
  return "";
}

/**
 * パス単位と操作単位のパラメータを 1 つの並びにまとめる。
 *
 * 同じ名前と場所（`in`）のものが両方にあれば、操作側で上書きする。OpenAPI の決まりどおり。
 * ヘッダー名は大文字小文字を区別しないので、小文字に揃えて突き合わせる。
 *
 * @param root 仕様の全体
 * @param item パス（`/users/{id}` の中身）
 * @param op 操作
 * @returns 名前と場所を持つパラメータの並び。`$ref` は辿ってある
 */
function mergedParams(root: Json, item: Json, op: Json): (Json & { name: string; in: string })[] {
  const merged = new Map<string, Json & { name: string; in: string }>();
  for (const list of [item.parameters, op.parameters]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const p = deref(root, raw);
      if (!isObj(p) || typeof p.name !== "string" || typeof p.in !== "string") continue;
      if (p.name.trim() === "") continue;
      const name = p.in === "header" ? p.name.toLowerCase() : p.name;
      merged.set(`${p.in}\u0000${name}`, p as Json & { name: string; in: string });
    }
  }
  return [...merged.values()];
}

/**
 * セキュリティの定義から、認証に要るヘッダーやクエリを足す。
 *
 * 値は変数（`{{token}}` / `{{apiKey}}`）で置く。本物の値を仕様から得ることはできないので、
 * 「ここに何か要る」ことを行として見せ、中身は変数の一覧で一度入れれば済むようにする。
 * エンドポイントを読み込むたびに Authorization を打ち直す手間を無くすのが狙い。
 *
 * 複数の選択肢（`security` の配列）があるときは先頭だけを使う。全部を足すと、
 * どれか 1 つで済むはずの認証を同時に送ることになる。
 *
 * Basic 認証は Auth… ダイアログで入れられるので足さない。Cookie は Send cookies の役目。
 *
 * @param root 仕様の全体
 * @param op 操作。`security` があれば全体の定義より優先する（空配列は「認証なし」）
 * @param query 足す先のクエリ。同じ名前が既にあれば足さない
 * @param headers 足す先のヘッダー。同じ名前（大文字小文字は区別しない）が既にあれば足さない
 */
function addSecurity(root: Json, op: Json, query: ApiParam[], headers: ApiParam[]): void {
  const requirements = Array.isArray(op.security)
    ? op.security
    : Array.isArray(root.security)
      ? root.security
      : [];
  const first: unknown = requirements[0];
  if (!isObj(first)) return;

  const components = isObj(root.components) ? root.components : {};
  const schemes = isObj(components.securitySchemes)
    ? components.securitySchemes
    : isObj(root.securityDefinitions)
      ? root.securityDefinitions
      : {};

  const addHeader = (name: string, value: string) => {
    const lower = name.toLowerCase();
    if (headers.some((h) => h.name.toLowerCase() === lower)) return;
    headers.push({ name, value, required: true });
  };

  for (const key of Object.keys(first)) {
    const scheme = deref(root, has(schemes, key) ? schemes[key] : undefined);
    if (!isObj(scheme)) continue;
    const type = str(scheme.type).toLowerCase();
    const bearer =
      type === "oauth2" ||
      type === "openidconnect" ||
      (type === "http" && str(scheme.scheme).toLowerCase() === "bearer");
    if (bearer) {
      addHeader("Authorization", "Bearer {{token}}");
    } else if (type === "apikey" && str(scheme.name).trim() !== "") {
      const name = str(scheme.name);
      if (scheme.in === "header") {
        addHeader(name, "{{apiKey}}");
      } else if (scheme.in === "query" && !query.some((q) => q.name === name)) {
        query.push({ name, value: "{{apiKey}}", required: true });
      }
    }
  }
}

/**
 * 文字列から、空でない最初の行を取り出す。
 *
 * @param text 説明文。Markdown で複数行のことがある
 * @returns 前後の空白を落とした 1 行。{@link SUMMARY_LIMIT} で切る。無ければ空文字
 */
function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.slice(0, SUMMARY_LIMIT);
}

/**
 * ベースパスの書き方を揃える。
 *
 * `URL` に解釈させてパス部分だけを取り出すので、絶対 URL でも相対パスでも同じに扱える。
 * ホストとポートを捨てるのは、リクエストの宛先を仕様に決めさせないため。
 * 宛先は常に、ユーザーが仕様の場所として入れたオリジンとポートになる。
 *
 * @param raw `servers[0].url` や `basePath` の値
 * @returns `/api/v1` の形（先頭に `/`、末尾に `/` なし）。パスが無ければ空文字
 */
function cleanBase(raw: string): string {
  if (raw.trim() === "") return "";
  let path: string;
  try {
    path = new URL(raw.trim(), "http://localhost").pathname;
  } catch {
    return "";
  }
  const trimmed = path.replace(/\/+$/, "").replace(/^\/+/, "/");
  if (trimmed === "") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * OpenAPI 3 の `servers` からベースパスを決める。使うのは先頭の 1 つだけ。
 *
 * `{version}` のような変数は、定義にある既定値で埋める。埋めきれなければ
 * 正しいパスが分からないので、ベースパスなしとして扱う。
 *
 * @param root 仕様の全体
 * @returns ベースパス。無ければ空文字
 */
function serverBase(root: Json): string {
  const server: unknown = Array.isArray(root.servers) ? root.servers[0] : undefined;
  if (!isObj(server) || typeof server.url !== "string") return "";
  const variables = isObj(server.variables) ? server.variables : {};
  const url = server.url.replace(/\{([^{}]+)\}/g, (whole, name: string) => {
    const variable = has(variables, name) ? variables[name] : undefined;
    if (!isObj(variable)) return whole;
    const value = variable.default;
    return typeof value === "string" || typeof value === "number" ? String(value) : whole;
  });
  return /[{}]/.test(url) ? "" : cleanBase(url);
}

/**
 * 操作 1 つをエンドポイントにする。
 *
 * @param root 仕様の全体
 * @param v2 Swagger 2.0 なら true。ボディの書かれ方が違う
 * @param method メソッド
 * @param path ベースパスを付けたあとのパス
 * @param item パス単位の定義。共通のパラメータを持っていることがある
 * @param op 操作
 * @returns エンドポイント。ボディの雛形は 1 件ぶんの上限だけを見たもの
 */
function toEndpoint(
  root: Json,
  v2: boolean,
  method: Method,
  path: string,
  item: Json,
  op: Json,
): ApiEndpoint {
  const query: ApiParam[] = [];
  const headers: ApiParam[] = [];
  const form: ApiParam[] = [];
  let hasFile = false;
  let bodySchema: unknown = NONE;

  for (const p of mergedParams(root, item, op)) {
    const param = { name: p.name, value: paramValue(root, p), required: p.required === true };
    if (p.in === "query") {
      query.push(param);
    } else if (p.in === "header") {
      headers.push(param);
    } else if (v2 && p.in === "formData") {
      form.push(param);
      if (p.type === "file") hasFile = true;
    } else if (v2 && p.in === "body") {
      bodySchema = p.schema;
    }
    // パスのパラメータは `{{name}}` として変数に任せる。Cookie は Send cookies の役目。
  }
  addSecurity(root, op, query, headers);

  const tag = Array.isArray(op.tags) ? str(op.tags[0]).trim() : "";
  return {
    method,
    path,
    summary: firstLine(str(op.summary)) || firstLine(str(op.description)),
    ...(tag !== "" ? { tag } : {}),
    deprecated: op.deprecated === true,
    query,
    headers,
    body: v2 ? bodyV2(root, op, bodySchema, form, hasFile) : bodyV3(root, op),
  };
}

/**
 * 仕様のテキストを JSON として読み、OpenAPI の文書であることを確かめる。
 *
 * JSON でなかったときは、何を入れてしまったのかを言い当てる。
 * よくあるのは Swagger UI のページ（HTML）の場所や、YAML の場所を入れた場合。
 *
 * @param text 仕様のテキスト
 * @returns 仕様の全体
 * @throws 読めないとき。メッセージは画面にそのまま出す英語
 */
function readDocument(text: string): Json {
  const src = text.replace(/^\uFEFF/, "").trim();
  if (src === "") throw new Error("The spec is empty.");

  let data: unknown;
  try {
    data = JSON.parse(src);
  } catch {
    if (src.startsWith("<")) {
      throw new Error(
        "That is an HTML page, not a spec. Enter the location of the JSON file, such as /openapi.json.",
      );
    }
    if (/^(---|#|["']?[\w-]+["']?\s*:)/.test(src)) {
      throw new Error(
        "That looks like YAML, which is not supported. Enter the location of the JSON version of the spec.",
      );
    }
    throw new Error("That is not valid JSON.");
  }

  const versioned = (v: unknown) => typeof v === "string" || typeof v === "number";
  if (!isObj(data) || (!versioned(data.openapi) && !versioned(data.swagger))) {
    throw new Error('That is not an OpenAPI document: it has no "openapi" or "swagger" field.');
  }
  return data;
}

/**
 * 仕様のテキストから、エンドポイントの一覧を取り出す。
 *
 * 対応するのは JSON の OpenAPI 3.0 / 3.1 と Swagger 2.0。
 * 並びは仕様に書かれた順のまま。開発者が意図して並べていることが多いため。
 *
 * @param text 仕様のテキスト
 * @returns タイトル・バージョン・エンドポイントの一覧と、一覧に入れなかった数
 * @throws JSON でない、OpenAPI の文書でない、`paths` が無いとき。メッセージは画面にそのまま出す英語
 */
export function parseSpec(text: string): ApiSpec {
  const root = readDocument(text);
  if (!isObj(root.paths)) throw new Error('That document has no "paths".');
  const paths = root.paths;

  // 両方書かれていたら 3 系として読む。3 系の書き方のほうが情報が多いため。
  const v2 = typeof root.openapi !== "string" && typeof root.openapi !== "number";
  const base = v2 ? cleanBase(str(root.basePath)) : serverBase(root);
  const info = isObj(root.info) ? root.info : {};

  const endpoints: ApiEndpoint[] = [];
  let dropped = 0;
  let room = BODY_TOTAL_LIMIT;

  for (const key of Object.keys(paths)) {
    const item = deref(root, paths[key]);
    if (!isObj(item)) continue;
    // `/` で始まらないパスは、ポートの直後につなぐと別のホストを指す文字列になり得る。
    // `?` や `#` を含むものは、クエリの行と食い違う。どちらも仕様として不正なので捨てる。
    const valid = key.startsWith("/") && !/[?#]/.test(key);

    for (const name of Object.keys(item)) {
      const method = name.toUpperCase();
      const op = item[name];
      // trace のように送れないメソッドと、`parameters` などメソッドでないキーを飛ばす。
      if (!(METHODS as readonly string[]).includes(method) || !isObj(op)) continue;
      if (!valid || endpoints.length >= ENDPOINT_LIMIT) {
        dropped++;
        continue;
      }
      const endpoint = toEndpoint(root, v2, method as Method, base + key, item, op);
      if (endpoint.body?.kind === "json") {
        if (endpoint.body.text.length > room) endpoint.body = null;
        else room -= endpoint.body.text.length;
      }
      endpoints.push(endpoint);
    }
  }

  return {
    title: firstLine(str(info.title)),
    version: firstLine(typeof info.version === "number" ? String(info.version) : str(info.version)),
    endpoints,
    dropped,
  };
}

/**
 * ストレージから読んだ値が {@link ApiSpec} の形かを確かめる。
 *
 * 形が合わないものを一覧に流すと、読み込むときに例外になる。
 * 1 か所でも合わなければ全体を捨てる。仕様は Reload で取り直せるので、救う意味が薄い。
 *
 * @param value ストレージから読んだ値
 * @returns 形が合っていればその仕様。合わなければ null
 */
export function restoreSpec(value: unknown): ApiSpec | null {
  if (!isObj(value) || !Array.isArray(value.endpoints)) return null;

  const isParam = (p: unknown): p is ApiParam =>
    isObj(p) &&
    typeof p.name === "string" &&
    typeof p.value === "string" &&
    typeof p.required === "boolean";
  const isParams = (list: unknown): list is ApiParam[] =>
    Array.isArray(list) && list.every(isParam);
  const isBody = (b: unknown): b is ApiBody | null =>
    b === null ||
    (isObj(b) &&
      ((b.kind === "json" && typeof b.text === "string") ||
        (b.kind === "form" && isParams(b.fields))));

  const endpoints: ApiEndpoint[] = [];
  for (const e of value.endpoints) {
    if (
      !isObj(e) ||
      !(METHODS as readonly unknown[]).includes(e.method) ||
      typeof e.path !== "string" ||
      typeof e.summary !== "string" ||
      (e.tag !== undefined && typeof e.tag !== "string") ||
      typeof e.deprecated !== "boolean" ||
      !isParams(e.query) ||
      !isParams(e.headers) ||
      !isBody(e.body)
    ) {
      return null;
    }
    endpoints.push(e as unknown as ApiEndpoint);
  }

  return {
    title: str(value.title),
    version: str(value.version),
    endpoints,
    dropped: typeof value.dropped === "number" ? value.dropped : 0,
  };
}

/**
 * 仕様の場所（パス欄と同じ書き方）から、ポートの部分を取り出す。
 * エンドポイントを読み込むとき、仕様を取ってきたのと同じポートへ向けるために使う。
 *
 * 数字だけを取るのは、`:8000@evil.com/openapi.json` のような入力から
 * `@evil.com` までをポートとして持ち回らないため。
 *
 * @param path 仕様の場所。`":8000/openapi.json"` の形
 * @returns `":8000"` の形。ポートが書かれていなければ空文字
 */
export function specPort(path: string): string {
  const m = /^:\d+/.exec(path.trim());
  return m ? m[0] : "";
}

/**
 * エンドポイントを、エディタに読み込める Draft にする。
 *
 * - パスの `{id}` は変数の `{{id}}` に置き換える。変数の一覧に `id` を入れれば、そのまま送れる
 * - 必須のクエリはパスに載せ、任意のクエリはチェックを外した行にして、要るものだけ入れられるようにする
 * - ヘッダーとフォームの行も、必須だけにチェックを入れる。任意の項目を空の値で送ると、
 *   サーバーの検証に引っかかることがあるため
 * - JSON のボディは raw モードで入れる。入れ子を持てるのが raw だけのため
 *
 * 送信はしない。読み込んだあとに送るかどうかはユーザーが決める。
 *
 * @param ep 読み込むエンドポイント
 * @param origin 仕様を取ってきたオリジン。`"http://localhost"` の形
 * @param port 仕様を取ってきたポート。{@link specPort} の戻り値。`":8000"` の形でなければ無視する
 * @returns 全項目が揃った Draft
 */
export function endpointToDraft(ep: ApiEndpoint, origin: string, port: string): Draft {
  const base = emptyDraft();

  // ポートとパスは、ここでも形を確かめてからつなぐ。保存してあった一覧が書き換えられていても、
  // `:8000@evil.com` のような、ホストを差し替える文字列を自分では作らないようにするため。
  // 最後の砦は送信時の buildUrl で、これはその手前の用心。
  const safePort = /^:\d+$/.test(port) ? port : "";
  const bare = ep.path.split(/[?#]/)[0];
  const rooted = bare.startsWith("/") ? bare : `/${bare}`;
  // 既に `{{id}}` と書かれているものは二重に包まない。
  let path = safePort + rooted.replace(/(?<!\{)\{([^{}]+)\}(?!\})/g, "{{$1}}");

  // クエリの書き出しは Params タブと同じ関数に任せる。`&` や `#` の扱いを 1 か所に揃えるため。
  let params: HeaderRow[] = [];
  for (const q of ep.query) {
    const row = newHeader();
    const next = editParam(path, [...params, row], row.id, {
      key: q.name,
      value: q.value,
      enabled: q.required,
    });
    path = next.path;
    params = next.params;
  }

  const toRows = (list: ApiParam[]): HeaderRow[] =>
    list.map((p) => ({ ...newHeader(), key: p.name, value: p.value, enabled: p.required }));

  const headers = toRows(ep.headers);
  const body = ep.method === "GET" || ep.method === "HEAD" ? null : ep.body;

  // raw モードは Content-Type を自動で付けないので、JSON を送るならここで行を足しておく。
  if (
    body?.kind === "json" &&
    !headers.some((h) => h.enabled && h.key.trim().toLowerCase() === "content-type")
  ) {
    headers.unshift({ ...newHeader(), key: "Content-Type", value: "application/json" });
  }

  const fields = body?.kind === "form" ? toRows(body.fields) : [];

  return {
    ...base,
    method: ep.method,
    origin,
    path,
    params: reconcileParams(params, path),
    headers: headers.length > 0 ? headers : [newHeader()],
    bodyMode: body?.kind === "json" ? "raw" : body?.kind === "form" ? "form" : base.bodyMode,
    bodyFields: fields.length > 0 ? fields : [newHeader()],
    body: body?.kind === "json" ? body.text : "",
  };
}

/**
 * 画面に並べるため、タグごとにまとめ直す。保存リクエストの `groupSaved` と同じ流儀。
 *
 * タグ名は昇順（`localeCompare`）に並べ、タグの無いかたまりは最後に置く。
 * タグの無いものが 1 件もないときは、そのかたまり自体を含めない。
 * タグの中の順番は、仕様に出てきた順のままにする。
 *
 * @param eps エンドポイントの一覧
 * @returns `[タグ名, その中のエンドポイント]` の配列。タグなしのタグ名は undefined。空なら空配列
 */
export function groupEndpoints(eps: ApiEndpoint[]): [string | undefined, ApiEndpoint[]][] {
  const map = new Map<string, ApiEndpoint[]>();
  const untagged: ApiEndpoint[] = [];
  for (const ep of eps) {
    if (!ep.tag) {
      untagged.push(ep);
      continue;
    }
    if (!map.has(ep.tag)) map.set(ep.tag, []);
    map.get(ep.tag)!.push(ep);
  }
  const out: [string | undefined, ApiEndpoint[]][] = [...map.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  if (untagged.length > 0) out.push([undefined, untagged]);
  return out;
}
