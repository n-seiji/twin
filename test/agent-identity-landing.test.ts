import { describe, expect, it } from 'vitest';
import { runTicket } from '../src/core/orchestrator';
import { Tracker } from '../src/core/tracker';
import { fakeWorkspaces, scriptedAgent } from './helpers';
import { landingEnv } from './landing-env';

const env = landingEnv();

describe('分身用の GitHub App の身元で、着地だけの実行', () => {
  it('エージェントを呼ばない実行は、トークンを作れなくても失敗しない（作るのは、最初の呼び出しの直前）', async () => {
    env.setAutonomy('dark');
    env.home.saveConfig({
      ...env.home.loadConfig(),
      agentApp: { appId: '12345' },
    });
    const g = env.atLanding();
    g.openPull();
    const ex = env.exec();
    const { agent, calls } = scriptedAgent([]);
    let minted = 0;
    const status = await runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(g.gh),
        workspaces: fakeWorkspaces(() => env.workspace),
        home: env.home,
        // 秘密鍵が読み込まれていない: 作ろうとすれば失敗する
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: () => {},
        agent,
        exec: ex.exec,
        mintAgentToken: async () => {
          minted++;
          throw new Error('作れません');
        },
        sleep: async () => {},
      },
    );
    expect(status).toBe('done');
    expect(calls).toHaveLength(0);
    expect(minted).toBe(0);
  });
});
