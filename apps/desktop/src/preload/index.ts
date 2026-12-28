import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { FILE_ICON_CHANNEL, EDITOR_IPC, DOCKER_FILES_IPC, type DockerFilesApi, type DockerFilesTabRequest, type EditorApi, type EditorDocument, IPC_CHANNELS, IPC_EVENTS, IPC_SEND, type ConsoleEvent, type ConsoleWorkspaceContext, type IpcChannel, type SshEvent, type IpcResult, type IvmApi, type SftpProgressDTO, type SftpDragErrorDTO, type EsxiDatastoreProgress } from '@ivm/shared';

const invoke = <T>(channel: IpcChannel, payload?: unknown): Promise<IpcResult<T>> =>
  ipcRenderer.invoke(channel, payload) as Promise<IpcResult<T>>;

/** Única superfície exposta ao renderer: funções tipadas, sem acesso a ipcRenderer, Node ou credenciais. */
const mainApi: IvmApi = {
  fileIcon: ext => ipcRenderer.invoke(FILE_ICON_CHANNEL, ext),
  onEditorSaved: cb => {
    const listener = (_: unknown, session: string, path: string) => cb(session, path);
    ipcRenderer.on(EDITOR_IPC.saved, listener);
    return () => { ipcRenderer.removeListener(EDITOR_IPC.saved, listener); };
  },
  esxiDatastore: req => invoke(IPC_CHANNELS.esxiDatastore,req),
  openEsxiDatastoreWindow: req => invoke(IPC_CHANNELS.esxiDatastoreWindowOpen,req),
  getEsxiDatastoreWindowContext: () => invoke(IPC_CHANNELS.esxiDatastoreWindowContext),
  onEsxiInventoryChanged: cb => {
    const listener=()=>cb();
    ipcRenderer.on(IPC_EVENTS.esxiInventoryChanged,listener);
    return ()=>ipcRenderer.removeListener(IPC_EVENTS.esxiInventoryChanged,listener);
  },
  onEsxiDatastoreProgress: cb => {
    const listener=(_:unknown,progress:EsxiDatastoreProgress)=>cb(progress);
    ipcRenderer.on(IPC_EVENTS.esxiDatastoreProgress,listener);
    return ()=>ipcRenderer.removeListener(IPC_EVENTS.esxiDatastoreProgress,listener);
  },
  listConnections: () => invoke(IPC_CHANNELS.connectionsList),
  createConnection: (req) => invoke(IPC_CHANNELS.connectionsCreate, req),
  updateConnection: (req) => invoke(IPC_CHANNELS.connectionsUpdate, req),
  deleteConnection: (id) => invoke(IPC_CHANNELS.connectionsDelete, id),
  testConnection: (id) => invoke(IPC_CHANNELS.connectionsTest, id),
  getInventory: () => invoke(IPC_CHANNELS.inventoryGet),
  getDashboard: () => invoke(IPC_CHANNELS.dashboardGet),
  probeCertificate: (id) => invoke(IPC_CHANNELS.certificateProbe, id),
  trustCertificate: (req) => invoke(IPC_CHANNELS.certificateTrust, req),
  powerAction: (req) => invoke(IPC_CHANNELS.vmPower, req),
  getVmDetails: (req) => invoke(IPC_CHANNELS.vmDetails, req),
  removeVm: req => invoke(IPC_CHANNELS.vmRemove,req),
  openConsoleWindow: req => invoke(IPC_CHANNELS.consoleWindowOpen,req),
  getConsoleWindowContext: () => invoke(IPC_CHANNELS.consoleWindowContext),
  selectConsoleTab: req => invoke(IPC_CHANNELS.consoleWindowSelect,req),
  closeConsoleTab: req => invoke(IPC_CHANNELS.consoleWindowClose,req),
  detachConsoleTab: req => invoke(IPC_CHANNELS.consoleWindowDetach,req),
  setConsoleFullscreen: enabled => invoke(IPC_CHANNELS.consoleFullscreen,enabled),
  onConsoleWindowChanged: cb => {
    const listener=(_:unknown,state:ConsoleWorkspaceContext)=>cb(state);
    ipcRenderer.on(IPC_EVENTS.consoleWindowChanged,listener);
    return ()=>ipcRenderer.removeListener(IPC_EVENTS.consoleWindowChanged,listener);
  },
  openConsole: (req) => invoke(IPC_CHANNELS.consoleOpen, req),
  guestClipboard: req=>invoke(IPC_CHANNELS.consoleGuestClipboard,req),
  sendConsole: (id, data) => ipcRenderer.send(IPC_SEND.consoleSend, id, data),
  closeConsole: (id) => ipcRenderer.send(IPC_SEND.consoleClose, id),
  onConsoleEvent: (cb: (e: ConsoleEvent) => void) => {
    const data = (_e: unknown, id: string, d: Uint8Array) => cb({ id, type: 'data', data: d });
    const state = (_e: unknown, id: string, s: { reason?: string }) => cb({ id, type: 'closed', reason: s.reason ?? '' });
    ipcRenderer.on(IPC_EVENTS.consoleData, data); ipcRenderer.on(IPC_EVENTS.consoleState, state);
    return () => { ipcRenderer.removeListener(IPC_EVENTS.consoleData, data); ipcRenderer.removeListener(IPC_EVENTS.consoleState, state); };
  },
  checkSshAvailability: (id) => invoke(IPC_CHANNELS.sshAvailability, id),
  openDockerFilesWindow: input => invoke(IPC_CHANNELS.dockerFilesOpen, input),
  docker: input => invoke(IPC_CHANNELS.docker, input),
  listSshProfiles: () => invoke(IPC_CHANNELS.sshProfilesList),
  createSshProfile: (req) => invoke(IPC_CHANNELS.sshProfileCreate, req),
  updateSshProfile: (req) => invoke(IPC_CHANNELS.sshProfileUpdate, req),
  deleteSshProfile: (id) => invoke(IPC_CHANNELS.sshProfileDelete, id),
  probeSshHostKey: (id) => invoke(IPC_CHANNELS.sshHostKeyProbe, id),
  trustSshHostKey: (req) => invoke(IPC_CHANNELS.sshHostKeyTrust, req),
  openSsh: (req) => invoke(IPC_CHANNELS.sshOpen, req),
  getSshMonitor: (id) => invoke(IPC_CHANNELS.sshMonitor, id),
  getSshSystemInfo: (profileId) => invoke(IPC_CHANNELS.sshSystemInfo, { profileId }),
  listSshCredentials: () => invoke(IPC_CHANNELS.sshCredentialsList),
  createSshCredential: (req) => invoke(IPC_CHANNELS.sshCredentialCreate, req),
  updateSshCredential: (req) => invoke(IPC_CHANNELS.sshCredentialUpdate, req),
  deleteSshCredential: (id) => invoke(IPC_CHANNELS.sshCredentialDelete, id),
  openSftp: (req) => invoke(IPC_CHANNELS.sftpOpen, req),
  listSftp: (req) => invoke(IPC_CHANNELS.sftpList, req),
  mkdirSftp: (req) => invoke(IPC_CHANNELS.sftpMkdir, req),
  renameSftp: (req) => invoke(IPC_CHANNELS.sftpRename, req),
  moveSftp: (req) => invoke(IPC_CHANNELS.sftpMove, req),
  deleteSftp: (req) => invoke(IPC_CHANNELS.sftpDelete, req),
  uploadSftp: (req) => invoke(IPC_CHANNELS.sftpUpload, req),
  uploadSftpDropped: (req) => invoke(IPC_CHANNELS.sftpUploadDropped, {
    sessionId: req.sessionId, path: req.path, files: req.files.map((file) => webUtils.getPathForFile(file as unknown as File)),
  }),
  openSftpFile: (req) => invoke(IPC_CHANNELS.sftpOpenFile, req),
  prepareSftpDrag: (req) => invoke(IPC_CHANNELS.sftpDragPrepare, req),
  previewSftpImage: (req) => invoke(IPC_CHANNELS.sftpImagePreview, req),
  startSftpDrag: (req) => ipcRenderer.send(IPC_SEND.sftpDragOut, req.sessionId, req.paths),
  onSftpDragError: (cb) => {
    const listener = (_event: unknown, error: SftpDragErrorDTO) => cb(error);
    ipcRenderer.on(IPC_EVENTS.sftpDragError, listener);
    return () => ipcRenderer.removeListener(IPC_EVENTS.sftpDragError, listener);
  },
  onSftpDragDone: (cb) => {
    const listener = (_event: unknown, sessionId: string) => cb(sessionId);
    ipcRenderer.on(IPC_EVENTS.sftpDragDone, listener);
    return () => ipcRenderer.removeListener(IPC_EVENTS.sftpDragDone, listener);
  },
  downloadSftp: (req) => invoke(IPC_CHANNELS.sftpDownload, req),
  downloadSftpMany: (req) => invoke(IPC_CHANNELS.sftpDownloadMany, req),
  closeSftp: (id) => invoke(IPC_CHANNELS.sftpClose, id),
  onSftpProgress: (cb) => {
    const listener = (_event: unknown, progress: SftpProgressDTO) => cb(progress);
    ipcRenderer.on(IPC_EVENTS.sftpProgress, listener);
    return () => ipcRenderer.removeListener(IPC_EVENTS.sftpProgress, listener);
  },
  writeSsh: (id, data) => ipcRenderer.send(IPC_SEND.sshWrite, id, data),
  resizeSsh: (id, cols, rows) => ipcRenderer.send(IPC_SEND.sshResize, id, cols, rows),
  closeSsh: (id) => ipcRenderer.send(IPC_SEND.sshClose, id),
  onSshEvent: (cb: (e: SshEvent) => void) => {
    const data = (_e: unknown, id: string, d: Uint8Array) => cb({ id, type: 'data', data: d });
    const state = (_e: unknown, id: string, s: { reason?: string }) => cb({ id, type: 'closed', reason: s.reason ?? '' });
    ipcRenderer.on(IPC_EVENTS.sshData, data); ipcRenderer.on(IPC_EVENTS.sshState, state);
    return () => { ipcRenderer.removeListener(IPC_EVENTS.sshData, data); ipcRenderer.removeListener(IPC_EVENTS.sshState, state); };
  },
  readClipboard: () => invoke(IPC_CHANNELS.clipboardRead),
  writeClipboard: (text) => invoke(IPC_CHANNELS.clipboardWrite, text),
  getVmDeviceOptions: (req) => invoke(IPC_CHANNELS.vmDeviceOptions, req),
  getVmEditOptions: (req) => invoke(IPC_CHANNELS.vmEditOptions, req),
  editVm: (req) => invoke(IPC_CHANNELS.vmEdit, req),
  listSnapshots: (req) => invoke(IPC_CHANNELS.snapshotsList, req),
  createSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsCreate, req),
  revertSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsRevert, req),
  deleteSnapshot: (req) => invoke(IPC_CHANNELS.snapshotsDelete, req),
};

const editor: EditorApi = {
  subscribe: cb => {
    const listener = (_: unknown, dto: EditorDocument) => cb(dto);
    ipcRenderer.on(EDITOR_IPC.open, listener);
    ipcRenderer.send(EDITOR_IPC.ready);
    return () => { ipcRenderer.removeListener(EDITOR_IPC.open, listener); };
  },
  save: (id, text) => ipcRenderer.invoke(EDITOR_IPC.action, 'save', id, text),
  close: id => ipcRenderer.invoke(EDITOR_IPC.action, 'close', id),
};
const dockerFiles: DockerFilesApi = {
  subscribe: cb => {
    const listener = (_: unknown, request: DockerFilesTabRequest) => cb(request);
    ipcRenderer.on(DOCKER_FILES_IPC.open, listener);
    ipcRenderer.send(DOCKER_FILES_IPC.ready);
    return () => { ipcRenderer.removeListener(DOCKER_FILES_IPC.open, listener); };
  },
};
// A janela de arquivos não recebe capacidades de administração de máquinas/SSH.
const filesApi = {
  dockerFiles, docker: mainApi.docker, fileIcon: mainApi.fileIcon, onEditorSaved: mainApi.onEditorSaved,
  openSftp: mainApi.openSftp, listSftp: mainApi.listSftp, mkdirSftp: mainApi.mkdirSftp, renameSftp: mainApi.renameSftp,
  moveSftp: mainApi.moveSftp, deleteSftp: mainApi.deleteSftp, uploadSftp: mainApi.uploadSftp,
  uploadSftpDropped: mainApi.uploadSftpDropped, openSftpFile: mainApi.openSftpFile, prepareSftpDrag: mainApi.prepareSftpDrag,
  previewSftpImage: mainApi.previewSftpImage, startSftpDrag: mainApi.startSftpDrag, onSftpDragError: mainApi.onSftpDragError,
  onSftpDragDone: mainApi.onSftpDragDone, downloadSftp: mainApi.downloadSftp, downloadSftpMany: mainApi.downloadSftpMany,
  closeSftp: mainApi.closeSftp, onSftpProgress: mainApi.onSftpProgress, readClipboard: mainApi.readClipboard,
  writeClipboard: mainApi.writeClipboard,
};
// The datastore renderer has no general inventory, credential, console, SSH or Docker API.
const datastoreApi = {
  esxiDatastore: mainApi.esxiDatastore, getEsxiDatastoreWindowContext: mainApi.getEsxiDatastoreWindowContext,
  onEsxiDatastoreProgress: mainApi.onEsxiDatastoreProgress, fileIcon: mainApi.fileIcon,
};
const consoleApi = {
  getConsoleWindowContext: mainApi.getConsoleWindowContext, openConsole: mainApi.openConsole, guestClipboard:mainApi.guestClipboard,
  selectConsoleTab:mainApi.selectConsoleTab, closeConsoleTab:mainApi.closeConsoleTab, detachConsoleTab:mainApi.detachConsoleTab,
  onConsoleWindowChanged:mainApi.onConsoleWindowChanged, setConsoleFullscreen:mainApi.setConsoleFullscreen,
  sendConsole: mainApi.sendConsole, closeConsole:mainApi.closeConsole, onConsoleEvent:mainApi.onConsoleEvent,
  readClipboard:mainApi.readClipboard, writeClipboard:mainApi.writeClipboard,
};
const api = process.argv.includes('--ivm-editor') ? { editor } : process.argv.includes('--ivm-docker-files') ? filesApi
  : process.argv.includes('--ivm-esxi-datastore') ? datastoreApi : process.argv.includes('--ivm-console') ? consoleApi : mainApi;
contextBridge.exposeInMainWorld('ivm', api);
