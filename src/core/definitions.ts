import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import {
  DEFAULT_DEFINITIONS,
  DEFINITIONS_CHANGED,
  KIND_COLORS,
  KIND_ICONS,
  KIND_ID,
  type Definitions,
  type DefinitionsState,
  type KindColor,
  type KindDef,
  type KindIcon,
} from '../shared/definitions';
import type { Stage } from '../shared/types';
import { validateRoute, withDone } from './domain';
import { replaceFile, saveFile } from './atomic-file';
import type { TwinHome } from './home';

/**
 * definitions.yaml（TwinHome の直下）。チケットの種類を本人が定義する唯一の場所。
 * 読み込みは境界で検証し、読めなければ最後に読めた定義（無ければ既定）で動いて警告を返す。
 * アプリが書くときは、コメントとキーの順を YAML の Document のまま保つ（workflow-edit.ts と同じ考え方）
 */

export const DEFINITIONS_FILE = 'definitions.yaml';

const MAX_KINDS = 20;
const MAX_ID = 40;
const MAX_NAME = 40;
const MAX_TEXT = 400;

type Parsed = { definitions: Definitions } | { errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 文字の項目。前後の空白は落とす。空や文字でないもの、長すぎるものは誤り */
function text(
  value: unknown,
  where: string,
  max: number,
  errors: string[],
): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${where} は、空でない文字で書きます`);
    return undefined;
  }
  if (value.trim().length > max) {
    errors.push(`${where} は ${max} 文字までです`);
    return undefined;
  }
  return value.trim();
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  where: string,
  errors: string[],
): T | undefined {
  if (
    typeof value === 'string' &&
    (allowed as readonly string[]).includes(value)
  )
    return value as T;
  errors.push(`${where} は ${allowed.join(' / ')} のどれかで書きます`);
  return undefined;
}

function parseKind(
  raw: unknown,
  index: number,
  errors: string[],
): KindDef | undefined {
  const at = `kinds[${index}]`;
  if (!isRecord(raw)) {
    errors.push(`${at} は、id や name を持つキーと値の形で書きます`);
    return undefined;
  }
  const before = errors.length;
  const fail = (msg: string) => errors.push(`${at}.${msg}`);

  let id: string | undefined;
  if (
    typeof raw.id !== 'string' ||
    !KIND_ID.test(raw.id) ||
    /^\d+$/.test(raw.id) ||
    raw.id.length > MAX_ID
  )
    fail(
      `id は半角の英小文字・数字・ハイフン（数字だけは不可、${MAX_ID} 文字まで）で書きます`,
    );
  else id = raw.id;

  const local: string[] = [];
  const name = text(raw.name, `${at}.name`, MAX_NAME, local);
  const definition = text(raw.definition, `${at}.definition`, MAX_TEXT, local);
  const icon = oneOf<KindIcon>(raw.icon, KIND_ICONS, `${at}.icon`, local);
  const color =
    raw.color === undefined || raw.color === null
      ? undefined
      : oneOf<KindColor>(raw.color, KIND_COLORS, `${at}.color`, local);
  const changes =
    raw.changes === undefined || raw.changes === null
      ? 'code'
      : oneOf(raw.changes, ['code', 'none'] as const, `${at}.changes`, local);
  errors.push(...local);

  let route: Stage[] | undefined;
  if (!Array.isArray(raw.route) || raw.route.length === 0)
    fail('route は、段階の一覧で書きます');
  else {
    const stages = withDone(raw.route.map(String) as Stage[]);
    try {
      validateRoute(stages);
      route = stages;
    } catch (error) {
      fail(`route: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (route && changes === 'none' && route.includes('implementation')) {
      fail(
        'route: changes: none の種類（変更を作らない）に implementation は入れられません',
      );
      route = undefined;
    }
  }

  if (errors.length > before || !id || !name || !definition || !icon || !route)
    return undefined;
  return {
    id,
    name,
    definition,
    icon,
    ...(color ? { color } : {}),
    route,
    changes: changes as 'code' | 'none',
  };
}

/**
 * 読み込んだ値と、画面から保存される値の、両方の境界。誤りは見つけた分をまとめて返す。
 * route の done は省いてよい。priority は無ければ既定の文を使う
 */
export function parseDefinitions(raw: unknown): Parsed {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { errors: ['kinds を持つキーと値の形で書きます'] };
  }
  if (!Array.isArray(raw.kinds)) {
    return { errors: ['kinds は、種類の一覧で書きます'] };
  }
  if (raw.kinds.length === 0)
    return { errors: ['kinds には、種類を 1 つ以上書きます'] };
  if (raw.kinds.length > MAX_KINDS)
    return { errors: [`kinds は ${MAX_KINDS} 個までです`] };

  const kinds: KindDef[] = [];
  const seen = new Set<string>();
  raw.kinds.forEach((item: unknown, i: number) => {
    const kind = parseKind(item, i, errors);
    if (!kind) return;
    if (seen.has(kind.id)) {
      errors.push(`kinds[${i}].id「${kind.id}」が重複しています`);
      return;
    }
    seen.add(kind.id);
    kinds.push(kind);
  });
  // 先頭の種類は、種類が決まっていないチケットの受け皿。報告だけの種類だと、そのチケットがコードを変えられなくなる
  if (kinds[0]?.changes === 'none')
    errors.push(
      `kinds[0]（先頭）は changes: none にできません。先頭の種類は、種類が決まっていないチケットの手順になるので、コードを変える種類を先頭に置いてください`,
    );

  const priority = { ...DEFAULT_DEFINITIONS.priority };
  if (raw.priority !== undefined && raw.priority !== null) {
    if (!isRecord(raw.priority))
      errors.push('priority は、urgent と important を持つ形で書きます');
    else
      for (const key of ['urgent', 'important'] as const) {
        if (raw.priority[key] === undefined) continue;
        const v = text(raw.priority[key], `priority.${key}`, MAX_TEXT, errors);
        if (v) priority[key] = v;
      }
  }
  return errors.length ? { errors } : { definitions: { kinds, priority } };
}

// ---- ファイルの書き出し ----

const HEADER = `twin の種類の定義。分身は、チケットを振り分けるときにここを読む
  id: ラベル twin:kind/<id> に使う（英小文字・数字・ハイフン）
  name: 画面に出す呼び名
  definition: どういうチケットがこの種類か（分身が読む）
  icon: ${KIND_ICONS.join(' / ')}
  color: ${KIND_COLORS.join(' / ')}（省くと無彩色）
  kinds の先頭: 種類が決まっていないチケットは、先頭の種類の手順で進める。分身が迷ったときの種類にもなる。
                そのため先頭は changes: none にできない（コードを変える種類を置く）
  route: 通る段階。problem, solutions, selection, implementation, review, report, done の順に、省くだけ
         （repo の WORKFLOW.md の routes.<id> で上書きできる）
  changes: none は、コードを変えず報告だけで終える種類（コミット・push・PR を出さない）。省くと、コードを変える`;

/** ファイルに書く形。省略できる値は書かない */
function plainKind(k: KindDef): Record<string, unknown> {
  return {
    id: k.id,
    name: k.name,
    definition: k.definition,
    icon: k.icon,
    ...(k.color ? { color: k.color } : {}),
    route: k.route,
    ...(k.changes === 'none' ? { changes: 'none' } : {}),
  };
}

const flowRoute = (doc: YAML.Document, route: Stage[]) => {
  const node = doc.createNode(route);
  node.flow = true;
  return node;
};

const TO_STRING = { lineWidth: 0, flowCollectionPadding: false } as const;

/** 初回に作るファイルの中身（既定の定義） */
export function defaultDefinitionsText(): string {
  const doc = new YAML.Document({
    kinds: DEFAULT_DEFINITIONS.kinds.map(plainKind),
    priority: DEFAULT_DEFINITIONS.priority,
  });
  const root = doc.contents as YAML.YAMLMap;
  root.commentBefore = HEADER.replace(/^/gm, ' ');
  const kinds = root.get(
    'kinds',
    true,
  ) as unknown as YAML.YAMLSeq<YAML.YAMLMap>;
  kinds.items.forEach((item, i) => {
    item.set('route', flowRoute(doc, DEFAULT_DEFINITIONS.kinds[i]!.route));
  });
  return doc.toString(TO_STRING);
}

function syncKind(doc: YAML.Document, map: YAML.YAMLMap, k: KindDef): void {
  const plain = plainKind(k);
  for (const key of ['name', 'definition', 'icon', 'color', 'changes']) {
    if (key in plain) {
      if (map.get(key) !== plain[key]) map.set(key, plain[key]);
    } else map.delete(key);
  }
  if (!isDeepStrictEqual(map.toJSON().route, k.route))
    map.set('route', flowRoute(doc, k.route));
}

/**
 * ファイルの text の中身を defs にした全文を返す。コメントとキーの順、知らないキーは残す。
 * 種類は id で突き合わせ、残る種類はその場で書き換え、無くなった種類は外し、増えた種類は末尾の並びに足す。
 * 書いたあとに読み戻して defs と同じか確かめ、違えば投げる（この関数が最後の関門）
 */
export function editDefinitionsText(
  source: string,
  input: Definitions,
): string {
  const normalized = parseDefinitions(input);
  if ('errors' in normalized)
    throw new Error(`定義に誤りがあります: ${normalized.errors.join(' / ')}`);
  const defs = normalized.definitions;
  const doc = YAML.parseDocument(source);
  if (doc.errors.length)
    throw new Error(
      `${DEFINITIONS_FILE} を読めないため、書き換えを取りやめました: ${doc.errors[0]?.message ?? ''}`,
    );
  let value: unknown;
  try {
    value = doc.toJS();
  } catch (error) {
    throw new Error(
      `${DEFINITIONS_FILE} を読めないため、書き換えを取りやめました。参照先や YAML の書き方を確認してください（${reasons(error)}）`,
      { cause: error },
    );
  }
  const read = parseDefinitions(value);
  if ('definitions' in read && isDeepStrictEqual(read.definitions, defs))
    return source;
  if (!isRecord(doc.contents?.toJSON() ?? null) && doc.contents !== null)
    throw new Error(
      `${DEFINITIONS_FILE} がキーと値の形ではないため、書き換えを取りやめました`,
    );

  if (doc.contents === null)
    doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  const root = doc.contents as YAML.YAMLMap;
  const existing = root.get('kinds', true);
  const seq: YAML.YAMLSeq<unknown> = YAML.isSeq(existing)
    ? (existing as YAML.YAMLSeq<unknown>)
    : (doc.createNode([]) as YAML.YAMLSeq<unknown>);
  const byId = new Map<string, YAML.YAMLMap>();
  for (const item of seq.items)
    if (YAML.isMap(item)) {
      const id = item.get('id');
      if (typeof id === 'string') byId.set(id, item);
    }
  seq.items = defs.kinds.map((k) => {
    const found = byId.get(k.id);
    if (found) {
      syncKind(doc, found, k);
      return found;
    }
    const map = doc.createNode(plainKind(k)) as YAML.YAMLMap;
    map.set('route', flowRoute(doc, k.route));
    return map;
  });
  if (!YAML.isSeq(existing)) root.set('kinds', seq);

  const priority = root.get('priority', true);
  if (YAML.isMap(priority)) {
    for (const key of ['urgent', 'important'] as const)
      if (priority.get(key) !== defs.priority[key])
        priority.set(key, defs.priority[key]);
  } else root.set('priority', doc.createNode(defs.priority));

  const next = doc.toString(TO_STRING);
  const back = parseDefinitions(YAML.parse(next));
  if (!('definitions' in back) || !isDeepStrictEqual(back.definitions, defs))
    throw new Error(
      `${DEFINITIONS_FILE} の書き換えが意図した定義になりませんでした。取りやめました`,
    );
  return next;
}

// ---- ストア ----

const versionOf = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

const reasons = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * いま使う定義。ファイルが変わったときだけ読み直す（手で編集した結果が、再起動なしで効く）。
 * 読めない・検証に通らないときは、最後に読めた定義（無ければ既定）を使い続け、警告を返す
 */
export class DefinitionsStore {
  private good: Definitions = DEFAULT_DEFINITIONS;
  private lastText: string | undefined;
  private last: DefinitionsState = { definitions: DEFAULT_DEFINITIONS };

  constructor(
    private readonly home: Pick<TwinHome, 'file' | 'startupProblem'>,
  ) {}

  state(): DefinitionsState {
    if (this.home.startupProblem)
      return { definitions: this.good, warning: this.home.startupProblem };
    let source: string;
    try {
      source = fs.readFileSync(this.home.file(DEFINITIONS_FILE), 'utf8');
    } catch (error) {
      return this.fallback(`ファイルを読めません（${reasons(error)}）`);
    }
    if (source === this.lastText) return this.last;
    this.lastText = source;
    this.last = { ...this.interpret(source), version: versionOf(source) };
    return this.last;
  }

  private interpret(source: string): DefinitionsState {
    const doc = YAML.parseDocument(source);
    if (doc.errors.length)
      return this.fallback(
        `YAML として読めません（${doc.errors[0]?.message ?? ''}）`,
      );
    let value: unknown;
    try {
      value = doc.toJS();
    } catch (error) {
      return this.fallback(`YAML として読めません（${reasons(error)}）`);
    }
    const parsed = parseDefinitions(value);
    if ('errors' in parsed) return this.fallback(parsed.errors.join(' / '));
    this.good = parsed.definitions;
    return { definitions: parsed.definitions };
  }

  private fallback(why: string): DefinitionsState {
    const using =
      this.good === DEFAULT_DEFINITIONS ? '既定の定義' : '前に読めた定義';
    return {
      definitions: this.good,
      warning: `${DEFINITIONS_FILE} を使えないので、${using}で動いています: ${why}`,
    };
  }

  /**
   * 検証して書く。不正なら書かずに理由で投げる。読めないファイルは、手で書いたものを消さないよう上書きしない。
   * base は、画面が読んだときの版（state().version）。いまのファイルがそれと違えば、手で直した分を古い下書きで消さないよう断る。
   * 返す becameCodeChanging は、報告だけだった種類がコードを変えるものになった id（消して同じ id で足し直した場合も含む）
   */
  save(defs: Definitions, base: string | undefined): DefinitionsState {
    if (this.home.startupProblem) throw new Error(this.home.startupProblem);
    const parsed = parseDefinitions(defs);
    if ('errors' in parsed)
      throw new Error(`定義に誤りがあります:\n- ${parsed.errors.join('\n- ')}`);
    const file = this.home.file(DEFINITIONS_FILE);
    let current: string;
    let missing = false;
    try {
      current = fs.readFileSync(file, 'utf8');
    } catch (error) {
      // 無いときだけ既定から作る。ほかの失敗（権限、ディレクトリなど）で既定を書くと、手で書いたものを消しかねない
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(
          `${DEFINITIONS_FILE} を読めないため、書き換えを取りやめました（${reasons(error)}）`,
          { cause: error },
        );
      current = defaultDefinitionsText();
      missing = true;
    }
    if ((missing ? undefined : versionOf(current)) !== base)
      throw new Error(
        `${DEFINITIONS_FILE} は、読み込んだあとに変わりました。${DEFINITIONS_CHANGED}。読み直してから直してください`,
      );
    const before = this.state().definitions.kinds;
    const next = editDefinitionsText(current, parsed.definitions);
    if (next !== current) {
      saveFile('種類の定義（definitions.yaml）', () =>
        replaceFile(file, next, { replaceEntry: true }),
      );
    }
    this.lastText = undefined;
    const becameCodeChanging = before
      .filter(
        (k) =>
          k.changes === 'none' &&
          parsed.definitions.kinds.some(
            (n) => n.id === k.id && n.changes === 'code',
          ),
      )
      .map((k) => k.id);
    return { ...this.state(), becameCodeChanging };
  }
}
