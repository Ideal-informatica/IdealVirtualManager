import { APP_TITLE } from '../app-version';
import { registerFileIcons } from './file-icons';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron';
import { openDatabase } from '@ivm/database';
import { EncryptedFileVault, createFileSink, createLogger, type SecretCipher } from '@ivm/security';
import { IvmService, SshService } from '@ivm/service';
import { buildCsp } from './csp';
import { ConsoleHub } from './console-hub';
import { ConsoleWindows } from './console-window';
import { SshHub } from './ssh-hub';
import { DockerFilesWindow } from './docker-files-window';
import { EsxiImportHistory } from './esxi-import-history';
import { EsxiDatastoreWindows } from './esxi-datastore-window';
import { EditorWindow } from './editor-window';
import { SftpHub } from './sftp-hub';
import { registerIpcHandlers, registerIpcSendHandlers } from './ipc';
import { isTrustedSender } from './trusted-sender';
import { buildWebPreferences } from './window-options';
import { applicationIcon, windowLayout } from './window-layout';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const smokeTest = process.argv.includes('--smoke-test');
const ALLOWED_EXTERNAL_LINKS = new Set([
  'https://t.me/idealinformatica',
  'https://github.com/Ideal-informatica',
  'https://github.com/Ideal-informatica/IdealVirtualManager',
]);
const SFTP_DRAG_ICON_PNG = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABE0lEQVR4nO2ZsRHCMAxFPxxHS8UEVHQ0HA2DZAOGSJ0h2CCD0HA0dFSZgCotBVCAjsOQI7KcyCF6rR3ZT7rIhQDD6DcDzubT+XKTHFaUV8wmw69r8+mYdRei1kfSixNFeQWASgmALzLibE62e872D7JkCeAhkuaHt7V8s/KKWZ2KJ5R96eVdSIag+Nxq/xRoElfCB1UBQC6hLgDIJKIQAPwlohEAXm2WQ1QCAF+C9Q5IcXu/i89bEF0FuJiANiagTecFvNvoMV2LD19kO3GM/lYgRPZC0PkKmIA21oW0sS6kjQlo03oXCv3v9LcC1oUCYQLamIA2/y9AQzffGVZdKD53yNfqlLIOjQgQTYr4zokNQ8gdcjVIvJXDTU4AAAAASUVORK5CYII=';

/** Cifra do SO. Sem backend seguro (ex.: Linux "basic_text") o cofre se recusa a gravar: nunca há texto puro. */
const cipher: SecretCipher = {
  isAvailable: () => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend = (safeStorage as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.();
    return backend !== 'basic_text';
  },
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (data) => safeStorage.decryptString(data),
};

function createWindow(dataDir: string): BrowserWindow {
  const { restored, track } = windowLayout(dataDir);
  const iconPath = applicationIcon();
  const win = new BrowserWindow({
    x: restored.x, y: restored.y, width: restored.width, height: restored.height,
    minWidth: Math.min(960, restored.width), minHeight: Math.min(600, restored.height),
    show: false, backgroundColor: '#171d26', autoHideMenuBar:true,
    ...(iconPath ? { icon: iconPath } : {}),
    title: APP_TITLE,
    webPreferences: buildWebPreferences(join(__dirname, '../preload/index.js')),
  });

  track(win);
  win.on('page-title-updated', event => { event.preventDefault(); });
  if (restored.isMaximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_EXTERNAL_LINKS.has(url)) void shell.openExternal(url).catch(() => undefined);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedSender(url, devServerUrl)) event.preventDefault();
  });
  if (devServerUrl) void win.loadURL(devServerUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

async function main(): Promise<void> {
  // Preserva o perfil existente ao normalizar o nome em execução.
  const dataDir = app.getPath('userData');
  app.setName('Ideal Virtual Manager');
  app.setPath('userData', dataDir);
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  if (process.platform === 'win32') app.setAppUserModelId('com.idealinformatica.idealvirtualmanager');
  await app.whenReady();
  Menu.setApplicationMenu(null);

  const logger = createLogger(createFileSink(join(dataDir, 'logs', 'ivm.log')), { base: { app: 'ivm' } });
  const db = openDatabase(join(dataDir, 'ivm.sqlite'));
  const vault = new EncryptedFileVault(join(dataDir, 'secrets.json'), cipher);
  const service = new IvmService({ db, vault, logger, esxiTaskHistoryFile:join(dataDir,'esxi-tasks.json') });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [buildCsp(Boolean(devServerUrl))] } });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  const hub = new ConsoleHub(service, logger);
  const ssh = new SshService({ db, vault, logger });
  const sshHub = new SshHub(ssh, logger);
  const sftpHub = new SftpHub(ssh, logger);
  const dragIconPath = join(app.getPath('temp'), 'ideal-vm-sftp-drag-icon.png');
  await writeFile(dragIconPath, Buffer.from(SFTP_DRAG_ICON_PNG, 'base64'));
  const ipcLike = {
    handle: (channel: string, listener: (e: never, p?: unknown) => unknown) => ipcMain.handle(channel, (e: IpcMainInvokeEvent, payload) => (e.senderFrame === e.sender.mainFrame && (e.sender === win.webContents || dockerFiles.isOwner(e.sender) || esxiDatastoreWindows.isOwner(e.sender) || consoleWindows.allows(e.sender,channel,payload))) ? (listener as (e: unknown, p?: unknown) => unknown)(e, payload) : { ok: false, error: { code: 'PERMISSION', message: 'Origem não autorizada.' } }),
    on: (channel: string, listener: (e: never, ...a: unknown[]) => void) => ipcMain.on(channel, (e, ...args) => { if (e.senderFrame === e.sender.mainFrame && (e.sender === win.webContents || (dockerFiles.isOwner(e.sender) && channel === 'ivm:sftp:dragOut') || consoleWindows.allowsSend(e.sender,channel))) (listener as (e: unknown, ...a: unknown[]) => void)(e, ...args); }),
  };
  const trusted = (url: string | undefined) => isTrustedSender(url, devServerUrl);
  const win = createWindow(dataDir);
  const editor = new EditorWindow(sftpHub, win, dataDir, devServerUrl, sender => dockerFiles.isOwner(sender));
  const dockerFiles: DockerFilesWindow = new DockerFilesWindow(sftpHub, win, dataDir, () => ssh.list(), sender => editor.checkOwner(sender), devServerUrl, logger);
  const consoleWindows=new ConsoleWindows(service,hub,win,dataDir,devServerUrl);
  const esxiDatastoreWindows = new EsxiDatastoreWindows(service,win,dataDir,devServerUrl);
  registerFileIcons(win, sender => dockerFiles.isOwner(sender) || esxiDatastoreWindows.isOwner(sender));
  win.on('closed', () => { dockerFiles.destroy(); esxiDatastoreWindows.destroy(); consoleWindows.destroy(); });
  win.on('close', event => { if (!esxiDatastoreWindows.closeBeforeExit() || !editor.closeBeforeExit() || !dockerFiles.closeBeforeExit()) event.preventDefault(); });
  const extras = { hub, consoleWindows, ssh, sshHub, sftpHub, editor, dockerFiles, esxiDatastoreWindows, esxiImportHistory:new EsxiImportHistory(dataDir), dialogs: {
    chooseVmPackage: (defaultPath?:string) => dialog.showOpenDialog(win, { ...(defaultPath?{defaultPath}:{}), title: 'Importar OVA, OVF ou VMX', properties: ['openFile'], filters: [{name:'Appliances OVA / OVF e backups VMX',extensions:['ova','ovf','vmx']}] }),
    chooseUploadFiles: () => dialog.showOpenDialog({ title: 'Selecionar arquivos para enviar', properties: ['openFile', 'multiSelections'] }),
    chooseDownloadPath: async (defaultName: string) => { const result = await dialog.showSaveDialog({ title: 'Salvar arquivo remoto', defaultPath: defaultName }); return { canceled: result.canceled, filePath: result.filePath }; },
    chooseDownloadDirectory: () => dialog.showOpenDialog({ title: 'Selecionar pasta para os downloads', properties: ['openDirectory', 'createDirectory'] }),
    confirmOverwrite: async (message: string) => {
      const result = await dialog.showMessageBox({ type: 'warning', title: 'Confirmar substituição', message: 'Um ou mais arquivos já existem no destino.', detail: `${message}\n\nDeseja substituir os arquivos existentes?`, buttons: ['Substituir', 'Cancelar'], defaultId: 1, cancelId: 1, noLink: true });
      return result.response === 0;
    },
    openFile: (localPath: string) => shell.openPath(localPath),
    confirmExecutable: async (fileName: string) => {
      const result = await dialog.showMessageBox({ type: 'warning', title: 'Abrir arquivo executável ou script?', message: `O arquivo "${fileName}" pode executar código no computador.`, detail: 'O Ideal Virtual Manager fará o download de uma cópia temporária e solicitará ao sistema operacional que abra o arquivo. Só continue se você confiar na origem.', buttons: ['Abrir arquivo', 'Cancelar'], defaultId: 1, cancelId: 1, noLink: true });
      return result.response === 0;
    },
  }, clipboard: { read: () => clipboard.readText(), write: (t: string) => clipboard.writeText(t) } };
  registerIpcHandlers(ipcLike as never, service, logger, trusted, extras);
  registerIpcSendHandlers(ipcLike as never, hub, trusted, sshHub, sftpHub, dragIconPath);

  logger.info('aplicativo iniciado', { version: app.getVersion(), electron: process.versions.electron });

  if (smokeTest) {
    win.webContents.once('did-finish-load', async () => {
      const checks = await win.webContents.executeJavaScript(`({
        apiExposed: typeof window.ivm?.listConnections === 'function',
        noRequire: typeof require === 'undefined',
        noProcess: typeof process === 'undefined',
        title: document.title,
        nav: [...document.querySelectorAll('nav button')].map(b => b.textContent),
      })`);
      process.stdout.write(`SMOKE ${JSON.stringify(checks)}\n`);
      const ok = checks.apiExposed && checks.noRequire && checks.noProcess && checks.nav.length >= 3;
      db.close();
      app.exit(ok ? 0 : 1);
    });
  }

  app.on('before-quit', event => { if (!esxiDatastoreWindows.closeBeforeExit() || !editor.closeBeforeExit() || !dockerFiles.closeBeforeExit()) { event.preventDefault(); return; } hub.closeAll(); sshHub.closeAll(); sftpHub.closeAll(); void service.dispose(); });
  app.on('window-all-closed', () => { db.close(); app.quit(); });
}

void main();
