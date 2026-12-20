import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import type { Stage, TicketKind } from '../shared/types';
import { FRONT_MATTER } from './workflow';

/**
 * 「分身に聞く」の手順の変更が書き換える唯一の場所: WORKFLOW.md の front matter の `routes.<kind>`。
 * ほかのキー（hooks、merge、escalation、sensitive_paths など）と本文（プロンプト）には触れない。
 * コメントとキーの順は YAML ライブラリの Document のまま保ち、front matter の外（BOM、本文）は 1 バイトも変えない。
 * 書き換えたあとは、routes.<kind> 以外が読み込みの結果で同じかを確かめ、違えば書かずに投げる（この関数が最後の関門）
 */

const BOM = '\uFEFF';
const NEW_FILE_FRONT = (kind: TicketKind, stages: Stage[]): string =>
  `---\nroutes:\n  ${kind}: [${stages.join(', ')}]\n---\n`;

interface Parts {
  bom: string;
  /** front matter の開始行（`---` と改行）から、front matter の中身の手前まで */
  open: string;
  front: string;
  /** front matter の中身の後ろ（閉じの `---` と本文） */
  rest: string;
}

function split(text: string): Parts | undefined {
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const m = FRONT_MATTER.exec(body);
  if (!m) return undefined;
  const front = m[1] as string;
  // 開始行は、`---` の直後の改行（\n か \r\n）まで
  const open = body.startsWith('---\r\n') ? '---\r\n' : '---\n';
  return {
    bom,
    open,
    front,
    rest: body.slice(open.length + front.length),
  };
}

/** routes.<kind> を除いた、front matter の値と本文。書き換えの前後で同じでなければならないもの */
function untouched(
  text: string,
  kind: TicketKind,
): { rest: unknown; body: string; route: unknown } {
  const m = FRONT_MATTER.exec(text.replace(/^\uFEFF/, ''));
  const front = (m ? YAML.parse(m[1] ?? '') : {}) as Record<
    string,
    unknown
  > | null;
  const { routes, ...others } = (front ?? {}) as Record<string, unknown>;
  const { [kind]: route, ...otherRoutes } = (routes ?? {}) as Record<
    string,
    unknown
  >;
  return {
    // routes が空になるだけ（その種類しか無かった）なら、無いのと同じ
    rest: {
      others,
      routes: Object.keys(otherRoutes).length ? otherRoutes : undefined,
    },
    body: m ? (m[2] ?? '') : text,
    route,
  };
}

/**
 * WORKFLOW.md の text（無ければ undefined）の routes.<kind> を stages にした全文を返す。
 * 無いときは、routes だけの front matter のファイルを作る（読み込むと、ほかの設定はすべて既定になる）
 */
export function editRoute(
  text: string | undefined,
  kind: TicketKind,
  stages: Stage[],
): string {
  const next =
    text === undefined ? NEW_FILE_FRONT(kind, stages) : rewrite(text);
  if (text !== undefined) {
    const before = untouched(text, kind);
    const after = untouched(next, kind);
    if (
      !isDeepStrictEqual(before.rest, after.rest) ||
      before.body !== after.body ||
      !isDeepStrictEqual(after.route, stages)
    )
      throw new Error(
        'WORKFLOW.md の routes 以外が変わってしまうため、書き換えを取りやめました',
      );
  } else if (!isDeepStrictEqual(untouched(next, kind).route, stages)) {
    throw new Error('作る WORKFLOW.md が意図した手順になりませんでした');
  }
  return next;

  function rewrite(current: string): string {
    const parts = split(current);
    if (!parts) {
      // front matter が無いファイルの全文は本文。先頭に routes だけの front matter を足す
      if (current.replace(/^\uFEFF/, '').startsWith('---'))
        throw new Error(
          'WORKFLOW.md の先頭の --- が閉じていないため、routes を書き足せません',
        );
      return (
        (current.startsWith(BOM) ? BOM : '') +
        NEW_FILE_FRONT(kind, stages) +
        current.replace(/^\uFEFF/, '')
      );
    }
    const front = rewriteFront(parts.front, kind, stages);
    return parts.bom + parts.open + front + parts.rest;
  }
}

const flow = (stages: Stage[]): string => `[${stages.join(', ')}]`;

/**
 * front matter の中身の routes.<kind> を書き換える。元の文字は、書き換える範囲の外を 1 バイトも変えない:
 * - routes.<kind> があれば、その値の範囲だけを置き換える
 * - routes はあるが種類が無ければ、routes の最後の行の下に 1 行足す
 * - routes が無ければ、最後に足す
 * 上のどれでもない形（flow 形式の routes、値が空の routes など）は、YAML ライブラリで組み直す
 * （コメントは残るが、位置が動くことがある）。どちらも、書いたあとの確認（editRoute）を通る
 */
function rewriteFront(
  front: string,
  kind: TicketKind,
  stages: Stage[],
): string {
  const doc = YAML.parseDocument(front);
  if (doc.errors.length)
    throw new Error(
      `WORKFLOW.md の front matter を読めません: ${doc.errors[0]?.message ?? ''}`,
    );
  const root = doc.contents;
  if (root !== null && !YAML.isMap(root))
    throw new Error('WORKFLOW.md の front matter がキーと値の形ではありません');
  const nl = front.includes('\r\n') ? '\r\n' : '\n';
  const line = (indent: number, text: string) => `${' '.repeat(indent)}${text}`;

  if (root === null || (!root.flow && !root.has('routes'))) {
    const add = [line(0, 'routes:'), line(2, `${kind}: ${flow(stages)}`)].join(
      nl,
    );
    return front === '' ? add : front + nl + add;
  }
  const routes = root.get('routes', true);
  if (YAML.isMap(routes) && !routes.flow && !root.flow) {
    const value = routes.get(kind, true);
    if (YAML.isSeq(value) && value.range) {
      // ブロック形式の値の範囲は、最後の改行を含む。改行と、あとの行は残す
      const start = value.range[0];
      const end = start + front.slice(start, value.range[1]).trimEnd().length;
      return front.slice(0, start) + flow(stages) + front.slice(end);
    }
    const first = routes.items[0]?.key as { range?: number[] } | undefined;
    const last = routes.items.at(-1);
    const lastRange = (
      (last?.value ?? last?.key) as { range?: number[] } | null
    )?.range;
    const lastEnd =
      lastRange?.[1] === undefined
        ? undefined
        : front.slice(0, lastRange[1]).trimEnd().length;
    if (!value && first?.range && lastEnd !== undefined) {
      const k0 = first.range[0] as number;
      const indent = k0 - (front.lastIndexOf('\n', k0 - 1) + 1);
      const eol = front.indexOf('\n', lastEnd);
      const add = line(indent, `${kind}: ${flow(stages)}`);
      return eol < 0
        ? front + nl + add
        : front.slice(0, eol + 1) + add + nl + front.slice(eol + 1);
    }
  }

  // 組み直し
  if (root.has('routes') && !YAML.isMap(routes))
    throw new Error('WORKFLOW.md の routes がキーと値の形ではありません');
  const route = doc.createNode(stages);
  route.flow = true;
  doc.setIn(['routes', kind], route);
  const text = doc
    .toString({ lineWidth: 0, flowCollectionPadding: false })
    .replace(/\r?\n$/, '');
  return nl === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text;
}
