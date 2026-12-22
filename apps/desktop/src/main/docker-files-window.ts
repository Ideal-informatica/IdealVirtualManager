import { BrowserWindow, dialog, ipcMain } from 'electron';
import { join } from 'node:path';
import { ValidationError } from '@ivm/core';
import type { Logger } from '@ivm/security';
import { DOCKER_FILES_IPC, IPC_CHANNELS, type DockerFilesTabRequest, type DockerFilesTarget, type SshProfileDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';
import type { SftpHub } from './sftp-hub';
import { applicationIcon, windowLayout } from './window-layout';
import { buildWebPreferences } from './window-options';

export function parseDockerFilesTarget(value: unknown): DockerFilesTarget {
  const t = value as Partial<DockerFilesTarget> | null;
  if (!t || typeof t.id !== 'string' || typeof t.name !== 'string' || !t.name.trim() || t.name.length > 512 ||
      (t.running !== undefined && typeof t.running !== 'boolean')) throw new ValidationError('Origem Docker inválida.');
  const valid = t.kind === 'container' ? /^[a-f0-9]{64}$/.test(t.id)
    : t.kind === 'image' ? /^sha256:[a-f0-9]{64}$/.test(t.id)
    : t.kind === 'service' ? /^[a-z0-9]{25}$/.test(t.id)
    : t.kind === 'volume' ? /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(t.id) : false;
  if (!valid || !t.kind) throw new ValidationError('Identificador Docker inválido.');
  return { id: t.id, name: t.name, kind: t.kind, ...(t.running !== undefined ? { running: t.running } : {}) };
}

const fileChannels = new Set<string>(Object.entries(IPC_CHANNELS)
  .filter(([key]) => key.startsWith('sftp') || key.startsWith('clipboard')).map(([, channel]) => channel));

export class DockerFilesWindow {
  private window?: BrowserWindow;
  private ready = false;
  private createdAt = 0;
  private closingMain = false;
  private pending: DockerFilesTabRequest[] = [];
  private readonly profiles = new Set<string>();

  constructor(private readonly hub: SftpHub, private readonly main: BrowserWindow, private readonly dataDir: string,
    private readonly list: () => SshProfileDTO[], private readonly canClose: (sender: SenderLike) => boolean,
    private readonly devUrl?: string, private readonly logger?: Pick<Logger, 'info'>) {
    ipcMain.on(DOCKER_FILES_IPC.ready, e => {
      if (!this.isOwner(e.sender) || e.senderFrame !== e.sender.mainFrame) return;
      if (!this.ready && this.createdAt) this.logger?.info('Interface de arquivos Docker pronta', { elapsedMs: Math.round(performance.now() - this.createdAt) });
      this.ready = true;
      for (const request of this.pending.splice(0)) e.sender.send(DOCKER_FILES_IPC.open, request);
    });
  }

  isOwner(sender: unknown) { return Boolean(this.window && !this.window.isDestroyed() && sender === this.window.webContents); }
  allows(channel: string, payload: unknown) {
    const p = payload as { profileId?: string; action?: string; containerId?: unknown; dockerStorage?: unknown } | null;
    if (channel === IPC_CHANNELS.docker || channel === IPC_CHANNELS.sftpOpen) {
      if (!p || typeof p.profileId !== 'string' || !this.profiles.has(p.profileId)) return false;
      return channel === IPC_CHANNELS.docker ? p.action === 'inspectContainer' || p.action === 'inspectService'
        : p.containerId !== undefined || p.dockerStorage !== undefined;
    }
    return fileChannels.has(channel);
  }

  private create() {
    this.createdAt = performance.now();
    const { restored, track } = windowLayout(this.dataDir, false, true);
    const icon = applicationIcon();
    const win = new BrowserWindow({
      ...(icon ? { icon } : {}), x: restored.x, y: restored.y, width: restored.width, height: restored.height,
      minWidth: Math.min(850, restored.width), minHeight: Math.min(500, restored.height),
      title: 'Arquivos Docker • Ideal Virtual Manager', show: false, backgroundColor: '#171d26', autoHideMenuBar: true,
      webPreferences: { ...buildWebPreferences(join(__dirname, '../preload/index.js')), additionalArguments: ['--ivm-docker-files'] },
    });
    this.window = win;
    const owner = win.webContents;
    track(win);
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.on('will-prevent-unload', () => {
      this.closingMain = false;
      void dialog.showMessageBox(win, { type: 'info', message: 'Aguarde a conclusão das operações de arquivos antes de fechar a janela.' });
    });
    win.on('close', e => {
      if (!this.canClose(owner as unknown as SenderLike)) {
        e.preventDefault();
        this.closingMain = false;
        void dialog.showMessageBox(win, { type: 'info', message: 'Feche os arquivos desta janela no editor antes de encerrar o gerenciador.' });
      }
    });
    win.once('closed', () => {
      this.hub.closeOwner(owner as unknown as SenderLike);
      this.window = undefined; this.ready = false; this.createdAt = 0; this.pending = []; this.profiles.clear();
      if (this.closingMain && !this.main.isDestroyed()) setImmediate(() => { if (!this.main.isDestroyed()) this.main.close(); });
      this.closingMain = false;
    });
    // Exibe a janela nativa imediatamente. A interface tem uma página de entrada própria,
    // com feedback de carregamento; não aguarda o primeiro paint nem a conexão remota.
    if (restored.isMaximized) win.maximize();
    win.show();
    win.focus();
    this.logger?.info('Janela de arquivos Docker exibida', { elapsedMs: Math.round(performance.now() - this.createdAt) });
    const loading = this.devUrl ? win.loadURL(new URL('docker-files.html', this.devUrl).href)
      : win.loadFile(join(__dirname, '../renderer/docker-files.html'));
    void loading.catch(() => {
      if (!win.isDestroyed()) { dialog.showErrorBox('Arquivos Docker', 'Não foi possível carregar o gerenciador.'); win.destroy(); }
    });
  }

  open(owner: SenderLike, value: unknown): null {
    if (this.main.isDestroyed() || owner !== this.main.webContents) throw new ValidationError('Origem não autorizada.');
    const p = value as { profileId?: unknown; target?: unknown } | null;
    const server = this.list().find(s => s.id === p?.profileId);
    if (!server || server.hostKeyStatus !== 'trusted') throw new ValidationError('Servidor Docker inválido ou não confiável.');
    const target = parseDockerFilesTarget(p?.target);
    if (!this.window) this.create();
    const win = this.window!;
    this.profiles.add(server.id);
    const request = { server, target };
    if (this.ready) win.webContents.send(DOCKER_FILES_IPC.open, request);
    else {
      if (this.pending.length >= 32) throw new ValidationError('Aguarde a abertura do gerenciador de arquivos.');
      this.pending.push(request);
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    return null;
  }

  closeBeforeExit() {
    if (!this.window) return true;
    this.closingMain = true;
    this.window.close();
    return false;
  }

  destroy() { if (this.window && !this.window.isDestroyed()) this.window.destroy(); }
}
