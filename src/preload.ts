import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CheckResult, TwinApi } from './shared/types';

// renderer に公開するのはこの API だけ。秘密の値は renderer に戻さない。
const api: TwinApi = {
  getAuthSettings: () => ipcRenderer.invoke('twin:getAuthSettings'),
  updateAuthSettings: (update) => ipcRenderer.invoke('twin:updateAuthSettings', update),
  runChecks: (only) => ipcRenderer.invoke('twin:runChecks', only),
  onCheckUpdate: (listener) => {
    const handler = (_event: IpcRendererEvent, result: CheckResult) => listener(result);
    ipcRenderer.on('twin:checkUpdate', handler);
    return () => ipcRenderer.off('twin:checkUpdate', handler);
  },
};

contextBridge.exposeInMainWorld('twin', api);
