import { errorText } from './dom';
import {
  DEFAULT_DEFINITIONS,
  type DefinitionsState,
  type KindDef,
  type Priority,
} from '../shared/definitions';

/**
 * 画面が使っている種類の定義（definitions.yaml を core が読んだもの）。
 * 画面の描画の関数は kinds を引数で受ける純粋な関数にして、ここから渡す。
 * 読めるまでは既定の定義。読み直しに失敗しても、前の定義を残す（種類の名前が消えて画面が壊れないように）
 */

let state: DefinitionsState = { definitions: DEFAULT_DEFINITIONS };

export const currentKinds = (): readonly KindDef[] => state.definitions.kinds;

/** priority の文（種類の編集が保存するとき、そのまま返す。画面は書き換えない） */
export const currentPriority = (): Priority => state.definitions.priority;

/** 読んだファイルの版。保存のとき core に返す（読んだあとに手で直されていないかの確認用） */
export const currentVersion = (): string | undefined => state.version;

/** 定義が読めなかったときの警告（使っているのは前の定義か既定）。無ければ undefined */
export const definitionsWarning = (): string | undefined => state.warning;

/** 定義が変わった（または警告が変わった）ことを知らせる window のイベント */
export const DEFINITIONS_EVENT = 'twin:definitions';

export function setDefinitions(next: DefinitionsState): void {
  state = next;
  window.dispatchEvent(new CustomEvent(DEFINITIONS_EVENT));
}

/** core から読み直し、読めたかを返す。失敗したときは前の定義のまま、理由を警告にする */
export async function loadDefinitions(): Promise<boolean> {
  try {
    setDefinitions(await window.twin.definitions());
    return true;
  } catch (error) {
    setDefinitions({
      definitions: state.definitions,
      warning: `種類の定義を読めませんでした: ${errorText(error)}`,
    });
    return false;
  }
}
