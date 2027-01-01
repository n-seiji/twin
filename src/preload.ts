import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  CheckResult,
  LoginEvent,
  RunEvent,
  RunState,
  TwinApi,
} from './shared/types';

// renderer に公開するのはこの API だけ。秘密の値は renderer に戻さない。
const api: TwinApi = {
  onCoreStopped: (listener) => {
    const handler = (_event: IpcRendererEvent, message: string) =>
      listener(message);
    ipcRenderer.on('twin:coreStopped', handler);
    return () => ipcRenderer.off('twin:coreStopped', handler);
  },
  getAuthSettings: () => ipcRenderer.invoke('twin:getAuthSettings'),
  updateAuthSettings: (update) =>
    ipcRenderer.invoke('twin:updateAuthSettings', update),
  loadAgentAppKey: () => ipcRenderer.invoke('twin:loadAgentAppKey'),
  clearAgentAppKey: () => ipcRenderer.invoke('twin:clearAgentAppKey'),
  runChecks: (only) => ipcRenderer.invoke('twin:runChecks', only),
  onCheckUpdate: (listener) => {
    const handler = (_event: IpcRendererEvent, result: CheckResult) =>
      listener(result);
    ipcRenderer.on('twin:checkUpdate', handler);
    return () => ipcRenderer.off('twin:checkUpdate', handler);
  },
  getLoginStatus: () => ipcRenderer.invoke('twin:getLoginStatus'),
  startLogin: () => ipcRenderer.invoke('twin:startLogin'),
  submitLoginCode: (code) => ipcRenderer.invoke('twin:submitLoginCode', code),
  cancelLogin: () => ipcRenderer.invoke('twin:cancelLogin'),
  logout: () => ipcRenderer.invoke('twin:logout'),
  onLoginEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, loginEvent: LoginEvent) =>
      listener(loginEvent);
    ipcRenderer.on('twin:loginEvent', handler);
    return () => ipcRenderer.off('twin:loginEvent', handler);
  },
  openLoginUrl: (url) => ipcRenderer.invoke('twin:openLoginUrl', url),
  overview: (mode) => ipcRenderer.invoke('twin:overview', mode),
  repoRoutes: () => ipcRenderer.invoke('twin:repoRoutes'),
  definitions: () => ipcRenderer.invoke('twin:definitions'),
  saveDefinitions: (definitions, version) =>
    ipcRenderer.invoke('twin:saveDefinitions', definitions, version),
  saveConfig: (config) => ipcRenderer.invoke('twin:saveConfig', config),
  listTickets: () => ipcRenderer.invoke('twin:listTickets'),
  getTicket: async (id, onMerge) => {
    if (!onMerge) return ipcRenderer.invoke('twin:getTicket', id);
    const requestId = crypto.randomUUID();
    const receive = (_: IpcRendererEvent, key: string, reason: string) => {
      if (key === requestId) onMerge(reason);
    };
    ipcRenderer.on('twin:mergeAsk', receive);
    try {
      return await ipcRenderer.invoke('twin:getTicket', id, requestId);
    } finally {
      ipcRenderer.off('twin:mergeAsk', receive);
    }
  },
  runLog: (id) => ipcRenderer.invoke('twin:runLog', id),
  ticketDiff: (id) => ipcRenderer.invoke('twin:ticketDiff', id),
  askTwin: async (question, history, onPreview) => {
    const id = crypto.randomUUID();
    let frame: number | undefined;
    let latest = '';
    const receive = (_: IpcRendererEvent, key: string, text: string) => {
      if (key !== id) return;
      latest = text;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        onPreview(latest);
      });
    };
    ipcRenderer.on('twin:chatPreview', receive);
    try {
      return await ipcRenderer.invoke('twin:askTwin', question, history, id);
    } finally {
      ipcRenderer.off('twin:chatPreview', receive);
      if (frame !== undefined) cancelAnimationFrame(frame);
    }
  },
  interpretReply: (id, consultationId, text, direction) =>
    ipcRenderer.invoke(
      'twin:interpretReply',
      id,
      consultationId,
      text,
      direction,
    ),
  sendTypedReply: (id, interpretationId) =>
    ipcRenderer.invoke('twin:sendTypedReply', id, interpretationId),
  cancelTypedReply: (id, interpretationId) =>
    ipcRenderer.invoke('twin:cancelTypedReply', id, interpretationId),
  chatHistory: () => ipcRenderer.invoke('twin:chatHistory'),
  applyRouteProposal: (id) => ipcRenderer.invoke('twin:applyRouteProposal', id),
  cancelRouteProposal: (id) =>
    ipcRenderer.invoke('twin:cancelRouteProposal', id),
  createTicket: (repo, title, body) =>
    ipcRenderer.invoke('twin:createTicket', repo, title, body),
  adoptTicket: (id) => ipcRenderer.invoke('twin:adoptTicket', id),
  closeTicket: (id, reason) =>
    ipcRenderer.invoke('twin:closeTicket', id, reason),
  releaseTicket: (id) => ipcRenderer.invoke('twin:releaseTicket', id),
  setTicketKind: (id, kind) =>
    ipcRenderer.invoke('twin:setTicketKind', id, kind),
  setTicketPriority: (id, key, on) =>
    ipcRenderer.invoke('twin:setTicketPriority', id, key, on),
  runTicket: (id) => ipcRenderer.invoke('twin:runTicket', id),
  answerTicket: (id, text, consultationId, permitOption) =>
    ipcRenderer.invoke(
      'twin:answerTicket',
      id,
      text,
      consultationId,
      permitOption,
    ),
  openPullRequestAndContinue: (id) =>
    ipcRenderer.invoke('twin:openPullRequestAndContinue', id),
  stopRun: (id) => ipcRenderer.invoke('twin:stopRun', id),
  runState: () => ipcRenderer.invoke('twin:runState'),
  onRunEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, e: RunEvent) => listener(e);
    ipcRenderer.on('twin:runEvent', handler);
    return () => ipcRenderer.off('twin:runEvent', handler);
  },
  onRunState: (listener) => {
    const handler = (_event: IpcRendererEvent, s: RunState) => listener(s);
    ipcRenderer.on('twin:runState', handler);
    return () => ipcRenderer.off('twin:runState', handler);
  },
  openGitHub: (url) => ipcRenderer.invoke('twin:openGitHub', url),
  listMcp: () => ipcRenderer.invoke('twin:listMcp'),
  addMcp: (request) => ipcRenderer.invoke('twin:addMcp', request),
  removeMcp: (name) => ipcRenderer.invoke('twin:removeMcp', name),
  loginMcp: (name) => ipcRenderer.invoke('twin:loginMcp', name),
  speak: (text) => ipcRenderer.invoke('twin:speak', text),
  transcribe: (samples) => ipcRenderer.invoke('twin:transcribe', samples),
};

contextBridge.exposeInMainWorld('twin', api);
