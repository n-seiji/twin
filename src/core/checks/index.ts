import type { CheckId, CheckResult, CoreRequest } from '../../shared/types';
import { checkAgent } from './agent';
import { checkBrowser } from './browser';
import { checkEntire } from './entire';
import { checkTools } from './tools';

export const CHECK_TITLES: Record<CheckId, string> = {
  agent: 'Agent SDK が動くか',
  browser: '画面内のブラウザを Playwright で操作できるか',
  entire: 'Entire で分身の作業を記録できるか',
  tools: 'mise で入れたツールを見つけられるか',
};

const ORDER: CheckId[] = ['tools', 'browser', 'agent', 'entire'];

export async function runChecks(
  request: Extract<CoreRequest, { type: 'runChecks' }>,
  onUpdate: (result: CheckResult) => void,
): Promise<CheckResult[]> {
  const ids = ORDER.filter((id) => !request.only || request.only.includes(id));
  const results: CheckResult[] = [];
  for (const id of ids) {
    onUpdate({ id, title: CHECK_TITLES[id], status: 'running', summary: '確認中…' });
    const result = await runOne(id, request);
    results.push(result);
    onUpdate(result);
  }
  return results;
}

function runOne(id: CheckId, request: Extract<CoreRequest, { type: 'runChecks' }>): Promise<CheckResult> {
  switch (id) {
    case 'agent':
      return checkAgent(request.auth);
    case 'browser':
      return checkBrowser(request.cdpEndpoint, request.previewTitle);
    case 'tools':
      return checkTools();
    case 'entire':
      return checkEntire();
  }
}
