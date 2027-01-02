#!/usr/bin/env node
/** 隔離した twin を起動して、本人と同じ画面から操作する。使い方は SKILL.md */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { seed } from './seed.mjs';

const here = import.meta.dirname;
const root = path.resolve(here, '../../../..');
const [command, ...rest] = process.argv.slice(2);
const flags = new Map();
const words = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--accept') flags.set('accept', true);
  else if (rest[i].startsWith('--')) flags.set(rest[i].slice(2), rest[++i]);
  else words.push(rest[i]);
}
const name = process.env.TWIN_VERIFY_NAME ?? 'default';
if (!/^[\w-]+$/.test(name))
  throw new Error('TWIN_VERIFY_NAME は英数字と - _ だけ');
const base = path.join(root, 'out/verify-twin', name);
const dir = path.join(base, 'run');
const evidence = path.join(base, 'evidence');
const infoFile = path.join(dir, 'instance.json');

const readInfo = () => {
  try {
    return JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  } catch {
    return undefined;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** launch が作ったプロセスグループで、まだ動いているもの。pid の使い回しと区別するため、この checkout を引数に持つ組だけを自分のものとみなす */
const ours = (info) => {
  const members = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([, pgid]) => Number(pgid) === info.pid);
  return members.some((m) => m.join(' ').includes(root))
    ? members.map(([pid]) => Number(pid))
    : [];
};
const running = (info) => !!info && ours(info).length > 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function withPage(fn) {
  const info = readInfo();
  if (!running(info))
    throw new Error(
      'この名前の twin は動いていません。先に launch してください',
    );
  const { chromium } = createRequire(path.join(root, 'package.json'))(
    'playwright-core',
  );
  const browser = await chromium.connectOverCDP(
    `http://127.0.0.1:${info.port}`,
    { timeout: 10_000 },
  );
  try {
    for (const page of browser.contexts().flatMap((c) => c.pages()))
      if (await page.locator('#homeButton').count())
        return await fn(page, info);
    throw new Error('twin の画面が見つかりません');
  } finally {
    await browser.close(); // CDP の接続を切るだけで、アプリは閉じない
  }
}

function prepare() {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const sub of ['home', 'user-data', 'claude', 'bin'])
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  fs.mkdirSync(evidence, { recursive: true });
  const state = seed();
  fs.writeFileSync(
    path.join(dir, 'github.json'),
    JSON.stringify(state, null, 2),
  );
  fs.writeFileSync(path.join(dir, 'gh-calls.jsonl'), '');
  fs.writeFileSync(
    path.join(dir, 'home/config.yaml'),
    `repos:\n  - ${state.repo}\nautonomy: supervised\nclaude:\n  monthly_budget_usd: 1\n`,
  );
  // 今月の予算を使い切った記録。モデルを呼ぶ処理は、これを見て呼ぶ前に止まる
  fs.writeFileSync(
    path.join(dir, 'home/runs.jsonl'),
    `${JSON.stringify({ ticket: 'verify', ok: true, costUsd: 1, turns: 0, at: new Date().toISOString(), role: 'chat' })}\n`,
  );
  // アプリが相談を出したときに残す記録。無いと、文での返答が「ボタンで確定してください」になる
  fs.mkdirSync(path.join(dir, 'home/state'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'home/state/consultations.jsonl'),
    Object.entries(state.comments)
      .map(([number, [c]]) => {
        const labels = [...c.body.matchAll(/^\d+\. (.+?)(?:（推奨）)?$/gm)].map(
          (m) => m[1],
        );
        const reason = /reason=(\S+)/.exec(c.body)[1];
        return `${JSON.stringify({ ticket: `${state.repo}#${number}`, commentId: c.id, reason, labels, at: c.created_at })}\n`;
      })
      .join(''),
  );
  const shim = (tool, script) =>
    fs.writeFileSync(path.join(dir, 'bin', tool), `#!/bin/sh\n${script}\n`, {
      mode: 0o755,
    });
  shim(
    'gh',
    `exec "${process.execPath}" "${path.join(here, 'fake-gh.mjs')}" "$@"`,
  );
  // 待たせると、モデルを呼ぶ手前で「動いている」が続く
  const hold = Number(process.env.TWIN_VERIFY_RUN_HOLD_MS ?? 0) / 1000;
  if (!(hold >= 0)) throw new Error('TWIN_VERIFY_RUN_HOLD_MS は 0 以上の数');
  // 本物だと、架空の repo を GitHub から clone しに行く
  for (const tool of ['ghq', 'hop'])
    shim(
      tool,
      `[ "$1" = --version ] && echo "${tool} verify" && exit 0\nsleep ${hold} >/dev/null 2>&1\necho "verify: ${tool} は使えません" >&2\nexit 1`,
    );
}

function childEnv(port) {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(ANTHROPIC_|CLAUDE|GH_|GITHUB_|TWIN_)/.test(key)) delete env[key];
  return {
    ...env,
    PATH: [
      path.join(dir, 'bin'),
      path.dirname(process.execPath),
      env.PATH,
    ].join(':'),
    TWIN_HOME: path.join(dir, 'home'),
    TWIN_CDP_PORT: String(port),
    TWIN_VERIFY_DIR: dir,
    TWIN_VERIFY_GH_DELAY_MS: process.env.TWIN_VERIFY_GH_DELAY_MS ?? '0',
    // 窓を見たいときだけ、本人の前に出す
    ...(process.env.TWIN_VERIFY_SHOW !== '1' && {
      NODE_OPTIONS: `--require ${JSON.stringify(path.join(here, 'background.cjs'))}`,
    }),
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
  };
}

const commands = {
  async launch() {
    if (running(readInfo()))
      throw new Error(
        'この名前の twin はもう動いています。stop するか、TWIN_VERIFY_NAME を変えてください',
      );
    if (!fs.existsSync(path.join(root, 'node_modules/electron')))
      throw new Error('依存がありません。先に pnpm install を実行してください');
    prepare();
    const port = await freePort();
    const log = fs.openSync(path.join(dir, 'app.log'), 'a');
    const child = spawn(
      path.join(root, 'node_modules/.bin/electron-forge'),
      ['start', '--', `--user-data-dir=${path.join(dir, 'user-data')}`],
      {
        cwd: root,
        env: childEnv(port),
        detached: true,
        stdio: ['ignore', log, log],
      },
    );
    child.unref();
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    fs.writeFileSync(infoFile, JSON.stringify({ pid: child.pid, port, head }));
    const until = Date.now() + 180_000;
    let last;
    while (Date.now() < until && alive(child.pid)) {
      try {
        // 見出しだけでなく、種の相談の中身まで読めたら使える
        await withPage((page) =>
          page
            .getByText('決めるのに要ること')
            .first()
            .waitFor({ timeout: 3000 }),
        );
        // 窓がほかの窓に隠れると画面は「見えていない」扱いになり、文での返答が渡らない。アプリが終わるまで見えている扱いを保つ
        spawn(process.execPath, [import.meta.filename, 'keep-visible'], {
          cwd: root,
          detached: true,
          stdio: 'ignore',
        }).unref();
        console.log(
          `ready: port ${port}, pid ${child.pid}, ${head}\nevidence: ${evidence}`,
        );
        return;
      } catch (error) {
        last = error;
        await sleep(500);
      }
    }
    console.error(
      fs.readFileSync(path.join(dir, 'app.log'), 'utf8').slice(-3000),
    );
    await commands.stop();
    throw new Error(
      `起動できませんでした: ${last?.message ?? 'プロセスが終了'}`,
    );
  },

  /** launch が裏で動かす。アプリが終わると接続が切れて、自分も終わる */
  async 'keep-visible'() {
    // Playwright でつなぐと、確認の窓（confirm）を勝手に取り消すので、CDP を直接使う
    const { port } = readInfo();
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(
      targets.find((t) => t.title === 'twin').webSocketDebuggerUrl,
    );
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Emulation.setFocusEmulationEnabled',
          params: { enabled: true },
        }),
      );
    await new Promise((resolve) => (socket.onclose = resolve));
  },

  async doctor() {
    const info = readInfo();
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    const checks = [['自分が起動したプロセスが動いている', running(info)]];
    if (checks[0][1]) {
      checks.push([
        `起動したときのコミット ${info.head} が今の HEAD ${head} と同じ`,
        info.head === head,
      ]);
      const seen = await withPage(async (page) => {
        const o = await page.evaluate(() => window.twin.overview());
        const login = await page.evaluate(() => window.twin.getLoginStatus());
        return { repos: o.config.repos, loggedIn: login.loggedIn };
      });
      checks.push([
        '架空の repo だけを見ている',
        JSON.stringify(seen.repos) === '["demo/app"]',
      ]);
      checks.push([
        'Claude にログインしていない（費用が出ない）',
        seen.loggedIn === false,
      ]);
      const missing = unknownCalls();
      checks.push([
        `偽の gh が知らない呼び出しが無い${missing.length ? `: ${missing.join(', ')}` : ''}`,
        !missing.length,
      ]);
    }
    for (const [label, ok] of checks)
      console.log(`${ok ? 'OK' : 'NG'}  ${label}`);
    if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
  },

  async click() {
    const [role, label] = words;
    await withPage(async (page) => {
      const messages = [];
      page.on('dialog', async (d) => {
        messages.push(`${d.type()}: ${d.message()}`);
        await (flags.get('accept') ? d.accept() : d.dismiss());
      });
      const scope = flags.has('in') ? page.locator(flags.get('in')) : page;
      const css = role === 'css';
      const target = css
        ? scope.locator(label)
        : role === 'text'
          ? scope.getByText(label, { exact: true })
          : scope.getByRole(role, { name: label, exact: true });
      await (
        flags.has('nth') ? target.nth(Number(flags.get('nth'))) : target
      ).click({ timeout: 5000 });
      await sleep(800);
      for (const m of messages)
        console.log(`${flags.get('accept') ? '承諾' : '取り消し'} ${m}`);
    });
    console.log(`clicked: ${role} "${label}"`);
  },
  async fill() {
    const [label, value] = words;
    await withPage((page) =>
      page
        .getByLabel(label, { exact: true })
        .or(page.getByPlaceholder(label, { exact: true }))
        .filter({ visible: true })
        .first()
        .fill(value, { timeout: 5000 }),
    );
    console.log(`filled: "${label}"`);
  },
  async select() {
    const [label, option] = words;
    await withPage((page) =>
      page
        .getByLabel(label, { exact: true })
        .selectOption({ label: option }, { timeout: 5000 }),
    );
    console.log(`selected: "${label}" = "${option}"`);
  },
  press: () => withPage((page) => page.keyboard.press(words[0])),
  async wait() {
    await withPage((page) =>
      page
        .getByText(words[0])
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: Number(flags.get('timeout') ?? 10_000) }),
    );
    console.log(`visible: "${words[0]}"`);
  },
  text: () =>
    withPage(async (page) =>
      console.log(
        await page
          .locator(words[0] ?? '#detail')
          .first()
          .innerText(),
      ),
    ),
  aria: () =>
    withPage(async (page) =>
      console.log(
        await page
          .locator(words[0] ?? 'body')
          .first()
          .ariaSnapshot(),
      ),
    ),
  async shot() {
    const file = evidenceFile(words[0]);
    await withPage(async (page) => {
      await page.screenshot({ path: `${file}.png` });
      fs.writeFileSync(
        `${file}.aria.txt`,
        await page.locator('body').ariaSnapshot(),
      );
    });
    console.log(`${file}.png\n${file}.aria.txt`);
  },
  /** GitHub に書いた内容（ラベルの定義を作る分は除く）。名前を付けると evidence にも残す */
  writes() {
    const lines = calls()
      .filter(
        (c) =>
          c.status === 200 &&
          c.method !== 'GET' &&
          c.method !== 'GRAPHQL' &&
          c.path !== 'repos/demo/app/labels',
      )
      .map((c) => JSON.stringify(c));
    if (words[0])
      fs.writeFileSync(
        `${evidenceFile(words[0])}.writes.jsonl`,
        lines.map((l) => `${l}\n`).join(''),
      );
    console.log(lines.join('\n') || '（書き込みなし）');
  },
  issue() {
    const s = JSON.parse(readRun('github.json'));
    const i = s.issues.find((x) => x.number === Number(words[0]));
    if (!i) throw new Error(`Issue #${words[0]} はありません`);
    console.log(
      JSON.stringify(
        {
          state: i.state,
          state_reason: i.state_reason,
          labels: i.labels.map((l) => l.name),
          comments: (s.comments[i.number] ?? []).length,
        },
        null,
        2,
      ),
    );
  },
  async stop() {
    const info = readInfo();
    // 親だけが先に終わり、Electron が残ることがある。組の全員が消えるまで見る
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (!running(info)) break;
      process.kill(-info.pid, signal);
      for (let i = 0; i < 30 && running(info); i++) await sleep(100);
    }
    if (running(info))
      throw new Error(`止まらないプロセスがあります: ${ours(info).join(', ')}`);
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
    console.log(`stopped. evidence: ${evidence}`);
  },
};
function readRun(file) {
  if (!fs.existsSync(path.join(dir, file)))
    throw new Error(
      'この名前の twin のデータがありません。先に launch してください',
    );
  return fs.readFileSync(path.join(dir, file), 'utf8');
}
function calls() {
  return readRun('gh-calls.jsonl')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}
/** 偽の gh が答えを持たない呼び出し。WORKFLOW.md は、種の repo に置いていないので数えない */
function unknownCalls() {
  const unknown = calls().filter(
    (c) => c.status === 404 && !/contents\/WORKFLOW\.md/.test(c.path),
  );
  return [...new Set(unknown.map((c) => `${c.method} ${c.path}`))];
}
function evidenceFile(name) {
  if (!/^[\w-]+$/.test(name ?? ''))
    throw new Error('証拠の名前は英数字と - _ だけ');
  return path.join(evidence, name);
}

if (!command || !commands[command]) {
  console.error(
    '使い方: twin.mjs launch|doctor|click|fill|select|press|wait|text|aria|shot|writes|issue|stop（SKILL.md を参照）',
  );
  process.exit(2);
}
try {
  await commands[command]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
