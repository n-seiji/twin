import type { CheckResult } from '../../shared/types';
import { augmentedPath } from '../env';
import { which } from './tools';

const TITLE = 'Entire で分身の作業を記録できるか';

/**
 * 確かめること 3: Agent SDK から動かした分身のセッションが Entire に記録されるか。
 *
 * 試作では、Entire CLI が入っているかだけを確かめる。
 * 記録されるかどうかは、`entire enable` したリポジトリで分身に実際にコミットさせて
 * `entire checkpoint list` で確かめる必要がある（README の手順を参照）。
 */
export async function checkEntire(): Promise<CheckResult> {
  const location = which('entire', augmentedPath());
  if (!location) {
    return {
      id: 'entire',
      title: TITLE,
      status: 'skipped',
      summary:
        'Entire CLI が見つかりません（任意）。入れたら、README の手順で記録されるか確かめてください',
    };
  }
  return {
    id: 'entire',
    title: TITLE,
    status: 'warn',
    summary: `Entire CLI はあります（${location}）。記録されるかは README の手順で確かめてください`,
    details: { path: location },
  };
}
