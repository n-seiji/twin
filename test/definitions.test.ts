import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DefinitionsStore,
  defaultDefinitionsText,
  editDefinitionsText,
  parseDefinitions,
} from '../src/core/definitions';
import { TwinHome } from '../src/core/home';
import {
  DEFAULT_DEFINITIONS,
  DEFINITIONS_CHANGED,
  type Definitions,
  type KindDef,
} from '../src/shared/definitions';

const tmp: string[] = [];
const homeDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-defs-'));
  tmp.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const kind = (over: Partial<KindDef> = {}): KindDef => ({
  id: 'refactor',
  name: '整理',
  definition: '動きを変えずに中を整える',
  icon: 'wrench',
  route: ['problem', 'implementation', 'review', 'report', 'done'],
  changes: 'code',
  ...over,
});

const ok = (raw: unknown) => {
  const r = parseDefinitions(raw);
  if ('errors' in r) throw new Error(r.errors.join('\n'));
  return r.definitions;
};
const errors = (raw: unknown): string[] => {
  const r = parseDefinitions(raw);
  if (!('errors' in r)) throw new Error('通ってしまった');
  return r.errors;
};

describe('初回のファイル', () => {
  it('home を用意すると definitions.yaml が既定の中身で作られ、今の 4 種類がそのまま読める', () => {
    const home = new TwinHome(homeDir());
    home.ensure();
    const text = fs.readFileSync(home.file('definitions.yaml'), 'utf8');
    expect(ok(YAML.parse(text))).toEqual(DEFAULT_DEFINITIONS);
    expect(DEFAULT_DEFINITIONS.kinds.map((k) => k.id)).toEqual([
      'feature',
      'bug',
      'docs',
      'investigation',
    ]);
  });

  it('既定の feature の手順は仕様を含み、bug・docs・investigation は仕様を含まない', () => {
    const route = (id: string) =>
      DEFAULT_DEFINITIONS.kinds.find((k) => k.id === id)?.route;
    expect(route('feature')).toEqual([
      'problem',
      'solutions',
      'selection',
      'spec',
      'implementation',
      'review',
      'report',
      'done',
    ]);
    for (const id of ['bug', 'docs', 'investigation'])
      expect(route(id)).not.toContain('spec');
  });

  it('調査だけが変更を作らない（changes: none）。ほかは省略される', () => {
    const text = defaultDefinitionsText();
    expect(text).toMatch(/changes: none/);
    expect(text.match(/^ {4}changes:/gm)).toHaveLength(1);
  });

  it('すでにあるファイルは作り直さない', () => {
    const home = new TwinHome(homeDir());
    home.ensure();
    fs.writeFileSync(
      home.file('definitions.yaml'),
      '# 手で書いた\nkinds: []\n',
    );
    home.ensure();
    expect(fs.readFileSync(home.file('definitions.yaml'), 'utf8')).toBe(
      '# 手で書いた\nkinds: []\n',
    );
  });
});

describe('parseDefinitions（読み込みと保存の境界）', () => {
  const base = () => structuredClone(DEFAULT_DEFINITIONS);

  it('route の done は省いてよい（自動で付く）', () => {
    const raw = {
      kinds: [{ ...kind(), route: ['problem', 'report'] }],
      priority: base().priority,
    };
    expect(ok(raw).kinds[0]?.route).toEqual(['problem', 'report', 'done']);
  });

  it('color は任意。changes の省略は「コードを変える」', () => {
    const { changes: _c, ...rest } = kind();
    const d = ok({ kinds: [rest], priority: base().priority });
    expect(d.kinds[0]?.color).toBeUndefined();
    expect(d.kinds[0]?.changes).toBe('code');
  });

  it('priority が無ければ既定の文を使う', () => {
    expect(ok({ kinds: [kind()] }).priority).toEqual(
      DEFAULT_DEFINITIONS.priority,
    );
  });

  it.each([
    ['id が使えない文字', { id: 'Bug Fix' }, /id/],
    ['id が空', { id: '' }, /id/],
    ['id が数字だけ（並びが崩れる）', { id: '123' }, /id/],
    ['name が空', { name: ' ' }, /name/],
    ['definition が空', { definition: '' }, /definition/],
    ['icon が一覧に無い', { icon: 'rocket' }, /icon/],
    ['color が一覧に無い', { color: 'pink' }, /color/],
    ['changes が none 以外', { changes: 'maybe' }, /changes/],
    ['未知の段階', { route: ['problem', 'x', 'done'] }, /段階/],
    ['順序違い', { route: ['report', 'problem', 'done'] }, /順/],
    ['実装があるのにレビューが無い', { route: ['implementation'] }, /review/],
  ])('%s は理由つきで断る', (_n, over, pattern) => {
    const msgs = errors({
      kinds: [{ ...kind(), ...over }],
      priority: base().priority,
    });
    expect(msgs.join('\n')).toMatch(pattern);
    expect(msgs[0]).toMatch(/kinds\[0\]/);
  });

  it('変更を作らない種類に実装は入れられない', () => {
    const msgs = errors({
      kinds: [kind({ changes: 'none' })],
    });
    expect(msgs.join('\n')).toMatch(/implementation/);
  });

  it('id の重複、種類が 0 件、形の違うファイルを断る', () => {
    expect(errors({ kinds: [kind(), kind()] }).join()).toMatch(/重複/);
    expect(errors({ kinds: [] }).join()).toMatch(/1 つ以上/);
    expect(errors('こんにちは').join()).toMatch(/kinds/);
    expect(errors(null).join()).toMatch(/kinds/);
  });

  it('全部の誤りをまとめて返す（1 つ直すたびに次が出る形にしない）', () => {
    const msgs = errors({
      kinds: [kind({ id: 'A' }), kind({ icon: 'zzz' as never })],
    });
    expect(msgs.length).toBeGreaterThanOrEqual(2);
  });
});

describe('editDefinitionsText（コメントと並びを残して書く）', () => {
  const sample = `# 種類の定義（手で書いたコメント）
kinds:
  - id: docs # 記載
    name: 記載の修正
    definition: README やドキュメントの誤りを直す
    icon: doc
    color: green
    route: [implementation, review, report, done]
  # 調査は報告だけ
  - id: investigation
    name: 調査
    definition: 調べて報告する
    icon: search
    route: [problem, report, done]
    changes: none
priority:
  urgent: 急ぎ
  important: 大事
`;
  const parsed = (): Definitions => ok(YAML.parse(sample));

  it('変えていなければ 1 文字も変わらない', () => {
    expect(editDefinitionsText(sample, parsed())).toBe(sample);
  });

  it('名前を変えても、コメントとキーの順が残る', () => {
    const d = parsed();
    const next = editDefinitionsText(sample, {
      ...d,
      kinds: d.kinds.map((k) =>
        k.id === 'docs' ? { ...k, name: 'ドキュメント' } : k,
      ),
    });
    expect(next).toContain('# 種類の定義（手で書いたコメント）');
    expect(next).toContain('# 記載');
    expect(next).toContain('# 調査は報告だけ');
    expect(next).toContain('name: ドキュメント');
    expect(next.indexOf('id: docs')).toBeLessThan(next.indexOf('name:'));
    expect(ok(YAML.parse(next)).kinds[0]?.name).toBe('ドキュメント');
  });

  it('種類の追加と削除、並べ替えが効き、残る種類のコメントは残る', () => {
    const d = parsed();
    const added = kind();
    const next = editDefinitionsText(sample, {
      ...d,
      kinds: [added, d.kinds[1] as KindDef],
    });
    const back = ok(YAML.parse(next));
    expect(back.kinds.map((k) => k.id)).toEqual(['refactor', 'investigation']);
    expect(next).toContain('# 調査は報告だけ');
    expect(next).not.toContain('id: docs');
  });

  it('color を外すとキーごと消え、changes を code に戻すとキーが消える', () => {
    const d = parsed();
    const next = editDefinitionsText(sample, {
      ...d,
      kinds: d.kinds.map((k) =>
        k.id === 'docs'
          ? { ...k, color: undefined }
          : {
              ...k,
              changes: 'code' as const,
              route: ['problem', 'done' as const],
            },
      ),
    });
    expect(next).not.toContain('color:');
    expect(next).not.toContain('changes:');
  });

  it('priority を書き換える', () => {
    const d = parsed();
    const next = editDefinitionsText(sample, {
      ...d,
      priority: { urgent: '今日中', important: '大事' },
    });
    expect(ok(YAML.parse(next)).priority.urgent).toBe('今日中');
  });

  it('知らないキーは触らない', () => {
    const withExtra = sample.replace(
      'priority:',
      'memo: 手書きのメモ\npriority:',
    );
    const next = editDefinitionsText(withExtra, ok(YAML.parse(withExtra)));
    expect(next).toContain('memo: 手書きのメモ');
  });

  it('壊れた YAML は直せないので、既定から組み直さず投げる', () => {
    expect(() => editDefinitionsText('kinds: [', parsed())).toThrow(/読め/);
  });
});

describe('先頭の種類（種類が決まっていないチケットの受け皿）', () => {
  it('先頭が changes: none の定義は断る。コードを変える種類を先頭に置くよう案内する', () => {
    const e = errors({
      kinds: [
        kind({ id: 'research', route: ['problem', 'report'], changes: 'none' }),
        kind(),
      ],
    });
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('kinds[0]');
    expect(e[0]).toContain('先頭');
    expect(e[0]).toContain('changes: none');
  });

  it('先頭でなければ changes: none を置ける', () => {
    expect(
      ok({
        kinds: [
          kind(),
          kind({
            id: 'research',
            route: ['problem', 'report'],
            changes: 'none',
          }),
        ],
      }).kinds,
    ).toHaveLength(2);
  });
});

describe('DefinitionsStore', () => {
  const setup = () => {
    const home = new TwinHome(homeDir());
    home.ensure();
    return { home, store: new DefinitionsStore(home) };
  };

  it('ふだんは読み込んだ定義を返す。警告は無い', () => {
    const { store } = setup();
    expect(store.state()).toMatchObject({ definitions: DEFAULT_DEFINITIONS });
    expect(store.state().warning).toBeUndefined();
  });

  it('手で編集したファイルを、次に読むときに反映する', () => {
    const { home, store } = setup();
    store.state();
    const d = structuredClone(DEFAULT_DEFINITIONS);
    d.kinds.push(kind());
    fs.writeFileSync(
      home.file('definitions.yaml'),
      editDefinitionsText(defaultDefinitionsText(), d),
    );
    expect(store.state().definitions.kinds.map((k) => k.id)).toContain(
      'refactor',
    );
  });

  it('壊れたファイルでも落ちず、最後に読めた定義を使い、警告を返す', () => {
    const { home, store } = setup();
    const good = store.state();
    fs.writeFileSync(home.file('definitions.yaml'), 'kinds: [\n');
    const s = store.state();
    expect(s.definitions).toEqual(good.definitions);
    expect(s.warning).toMatch(/definitions\.yaml/);
  });

  it('未定義の別名でも前の定義を使い、直すまで理由を表示する', () => {
    const { home, store } = setup();
    const good = store.state();
    fs.writeFileSync(home.file('definitions.yaml'), 'kinds: *nai');
    const broken = store.state();
    expect(broken.definitions).toBe(good.definitions);
    expect(broken.warning).toMatch(/前に読めた定義.*YAML.*nai/);
    expect(store.state().warning).toBe(broken.warning);
    fs.writeFileSync(home.file('definitions.yaml'), defaultDefinitionsText());
    expect(store.state().warning).toBeUndefined();
  });

  it('知らないタグがあっても、ファイルの中身を標準エラーに出さない', () => {
    const { home, store } = setup();
    const emit = vi.spyOn(process, 'emitWarning').mockReturnValue(undefined);
    try {
      fs.writeFileSync(
        home.file('definitions.yaml'),
        defaultDefinitionsText() + '\nmemo: !foo secret\n',
      );
      store.state();
      expect(emit).not.toHaveBeenCalled();
    } finally {
      emit.mockRestore();
    }
  });

  it('検証に通らないファイルも、最後に読めた定義のまま警告する。直せば警告は消える', () => {
    const { home, store } = setup();
    store.state();
    const bad = defaultDefinitionsText().replace('icon: doc', 'icon: rocket');
    fs.writeFileSync(home.file('definitions.yaml'), bad);
    const s = store.state();
    expect(s.warning).toMatch(/icon/);
    expect(s.definitions).toEqual(DEFAULT_DEFINITIONS);
    fs.writeFileSync(home.file('definitions.yaml'), defaultDefinitionsText());
    expect(store.state().warning).toBeUndefined();
  });

  it('ファイルが無ければ既定から作って書く', () => {
    const { home, store } = setup();
    fs.rmSync(home.file('definitions.yaml'));
    const next = {
      ...DEFAULT_DEFINITIONS,
      priority: { urgent: 'a', important: 'b' },
    };
    expect(store.save(next, undefined).definitions).toEqual(next);
  });

  it('未定義のエイリアスも YAML の構文エラーと同じ案内で保存を断る', () => {
    const { home, store } = setup();
    const file = home.file('definitions.yaml');
    fs.writeFileSync(file, 'kinds: *missing');
    expect(() =>
      store.save(DEFAULT_DEFINITIONS, store.state().version),
    ).toThrow(
      /definitions\.yaml を読めないため、書き換えを取りやめました.*missing/,
    );
    expect(fs.readFileSync(file, 'utf8')).toBe('kinds: *missing');
  });

  it('ファイルを読めない（無い以外の失敗）ときは、既定で上書きせず、理由で断る', () => {
    const { home, store } = setup();
    fs.rmSync(home.file('definitions.yaml'));
    fs.mkdirSync(home.file('definitions.yaml')); // 読もうとすると EISDIR
    expect(() => store.save(DEFAULT_DEFINITIONS, undefined)).toThrow(
      /definitions\.yaml.*読めない/,
    );
    expect(fs.statSync(home.file('definitions.yaml')).isDirectory()).toBe(true);
  });

  it('起動のときから壊れていれば既定の定義で動く', () => {
    const home = new TwinHome(homeDir());
    home.ensure();
    fs.writeFileSync(home.file('definitions.yaml'), 'nothing: here\n');
    const s = new DefinitionsStore(home).state();
    expect(s.definitions).toEqual(DEFAULT_DEFINITIONS);
    expect(s.warning).toBeDefined();
  });

  it('ファイルが消えていても既定で動き、警告する', () => {
    const { home, store } = setup();
    fs.rmSync(home.file('definitions.yaml'));
    const s = store.state();
    expect(s.definitions).toEqual(DEFAULT_DEFINITIONS);
    expect(s.warning).toBeDefined();
  });

  it('save は検証して書き、コメントを残す。不正なら書かずに理由で投げる', () => {
    const { home, store } = setup();
    const d = structuredClone(DEFAULT_DEFINITIONS);
    d.kinds.push(kind());
    const saved = store.save(d, store.state().version);
    expect(saved.definitions.kinds.map((k) => k.id)).toContain('refactor');
    const text = fs.readFileSync(home.file('definitions.yaml'), 'utf8');
    expect(text).toContain('id: refactor');
    expect(text).toMatch(/^#/);

    const before = fs.readFileSync(home.file('definitions.yaml'), 'utf8');
    expect(() =>
      store.save({ ...d, kinds: [kind({ id: 'NG!' })] }, store.state().version),
    ).toThrow(/id/);
    expect(fs.readFileSync(home.file('definitions.yaml'), 'utf8')).toBe(before);
  });

  it('壊れているファイルへの save は、上書きせずに投げる（手で書いたものを消さない）', () => {
    const { home, store } = setup();
    fs.writeFileSync(home.file('definitions.yaml'), 'kinds: [\n');
    expect(() =>
      store.save(DEFAULT_DEFINITIONS, store.state().version),
    ).toThrow(/読め/);
    expect(fs.readFileSync(home.file('definitions.yaml'), 'utf8')).toBe(
      'kinds: [\n',
    );
  });

  it('読んだあとにファイルが変わっていたら、書かずに断る（手で直した分を、古い下書きで消さない）', () => {
    const { home, store } = setup();
    const read = store.state().version;
    expect(read).toBeDefined();
    const edited = `${defaultDefinitionsText()}# 手で足した\n`;
    fs.writeFileSync(home.file('definitions.yaml'), edited);
    expect(() => store.save(DEFAULT_DEFINITIONS, read)).toThrow(
      DEFINITIONS_CHANGED,
    );
    expect(fs.readFileSync(home.file('definitions.yaml'), 'utf8')).toBe(edited);
    // 読み直した版なら通る
    expect(() =>
      store.save(DEFAULT_DEFINITIONS, store.state().version),
    ).not.toThrow();
  });

  it('読んだときに無かったファイルが、あとから作られていても断る', () => {
    const { home, store } = setup();
    fs.rmSync(home.file('definitions.yaml'));
    expect(store.state().version).toBeUndefined();
    fs.writeFileSync(home.file('definitions.yaml'), defaultDefinitionsText());
    expect(() => store.save(DEFAULT_DEFINITIONS, undefined)).toThrow(
      DEFINITIONS_CHANGED,
    );
  });

  describe('報告だけの種類が、コードを変える種類になる保存', () => {
    const report = kind({
      id: 'report',
      route: ['problem', 'report', 'done'],
      changes: 'none',
    });
    const withReport = (extra: KindDef[] = []): Definitions => ({
      ...DEFAULT_DEFINITIONS,
      kinds: [...DEFAULT_DEFINITIONS.kinds.slice(0, 3), report, ...extra],
    });
    const seeded = () => {
      const { home, store } = setup();
      store.save(withReport(), store.state().version);
      return { home, store };
    };

    it('編集で changes: none から code にした id を返す', () => {
      const { store } = seeded();
      const next = withReport();
      next.kinds[3] = {
        ...report,
        route: ['problem', 'implementation', 'review', 'report', 'done'],
        changes: 'code',
      };
      expect(
        store.save(next, store.state().version).becameCodeChanging,
      ).toEqual(['report']);
    });

    it('消して同じ id で足し直しても返す', () => {
      const { store } = seeded();
      const next = withReport();
      next.kinds.splice(3, 1);
      next.kinds.push(
        kind({
          id: 'report',
          route: ['problem', 'implementation', 'review', 'report', 'done'],
        }),
      );
      expect(
        store.save(next, store.state().version).becameCodeChanging,
      ).toEqual(['report']);
    });

    it('消しただけ、報告だけのまま、もともとコードを変える種類は返さない', () => {
      const { store } = seeded();
      const removed = withReport();
      removed.kinds.splice(3, 1);
      expect(
        store.save(removed, store.state().version).becameCodeChanging,
      ).toEqual([]);
      const added = withReport([kind({ id: 'brand-new' })]);
      expect(
        store.save(added, store.state().version).becameCodeChanging,
      ).toEqual([]);
    });
  });
});
