import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CheckResult, LoginEvent, TwinApi } from './shared/types';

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
  getLoginStatus: () => ipcRenderer.invoke('twin:getLoginStatus'),
  startLogin: () => ipcRenderer.invoke('twin:startLogin'),
  submitLoginCode: (code) => ipcRenderer.invoke('twin:submitLoginCode', code),
  cancelLogin: () => ipcRenderer.invoke('twin:cancelLogin'),
  logout: () => ipcRenderer.invoke('twin:logout'),
  onLoginEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, loginEvent: LoginEvent) => listener(loginEvent);
    ipcRenderer.on('twin:loginEvent', handler);
    return () => ipcRenderer.off('twin:loginEvent', handler);
  },
  openLoginUrl: (url) => ipcRenderer.invoke('twin:openLoginUrl', url),
};

contextBridge.exposeInMainWorld('twin', api);
