import { applicationIcon, windowLayout } from './window-layout';
import { randomUUID } from 'node:crypto';
import { join, posix } from 'node:path';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { ValidationError } from '@ivm/core';
import { EDITOR_IPC, type EditorDocument } from '@ivm/shared';
import type { SenderLike } from './console-hub';
import type { SftpHub } from './sftp-hub';
import { buildWebPreferences } from './window-options';

type OpenDocument = { dto: EditorDocument; save(text: string): Promise<void>; saving: boolean; owner: SenderLike };

export class EditorWindow {
  private window?: BrowserWindow;
  private ready = false;
  private closingMain = false;
  private readonly docs = new Map<string, OpenDocument>();
  private readonly opening = new Map<string, SenderLike>();

  constructor(private readonly hub: SftpHub, private readonly main: BrowserWindow, private readonly dataDir: string, private readonly devUrl?: string, private readonly isFileOwner: (sender: SenderLike) => boolean = () => false) {
    ipcMain.on(EDITOR_IPC.ready, e => {
      if (!this.window || e.sender !== this.window.webContents || e.senderFrame !== e.sender.mainFrame) return;
      this.ready = true;
      for (const doc of this.docs.values()) e.sender.send(EDITOR_IPC.open, doc.dto);
    });
    ipcMain.handle(EDITOR_IPC.action, async (e, action: unknown, id: unknown, text: unknown) => {
      if (!this.window || e.sender !== this.window.webContents || e.senderFrame !== e.sender.mainFrame || typeof id !== 'string') return 'Editor não autorizado.';
      const doc = this.docs.get(id);
      if (!doc || doc.saving) return 'Documento indisponível ou salvamento em andamento.';
      if (action === 'close') { this.docs.delete(id); return null; }
      if (action !== 'save' || typeof text !== 'string') return 'Solicitação inválida.';
      if (doc.dto.readOnly) return 'Arquivo em somente leitura.';
      doc.saving = true;
      try {
        await doc.save(text);
        doc.dto.text = text;
        if (!doc.owner.isDestroyed?.()) doc.owner.send(EDITOR_IPC.saved, doc.dto.sessionId, doc.dto.path);
        return null;
      } catch (err) {
        return err instanceof ValidationError ? err.message : 'Falha ao salvar. Confira a sessão SFTP e as permissões do arquivo.';
      } finally { doc.saving = false; }
    });
  }

  private focus() {
    if (!this.window) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  private create() {
    const { restored, track } = windowLayout(this.dataDir, true);
    const icon = applicationIcon();
    const win = new BrowserWindow({
      ...(icon ? { icon } : {}),
      x: restored.x, y: restored.y, width: restored.width, height: restored.height,
      title: 'Editor • Ideal Virtual Manager', minWidth: Math.min(540, restored.width), minHeight: Math.min(340, restored.height),
      show: false, backgroundColor: '#111820', autoHideMenuBar: true,
      webPreferences: { ...buildWebPreferences(join(__dirname, '../preload/index.js')), additionalArguments: ['--ivm-editor'] },
    });
    this.window = win;
    track(win);
    this.ready = false;
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.on('will-prevent-unload', e => {
      const answer = dialog.showMessageBoxSync(win, {
        type: 'warning', message: 'Há alterações não salvas no editor.',
        detail: 'Volte ao editor para salvar os arquivos ou descarte as alterações de todas as abas.',
        buttons: ['Voltar ao editor', 'Descartar alterações'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (answer === 1) e.preventDefault();
      else this.closingMain = false;
    });
    win.on('close', e => {
      if ([...this.docs.values()].some(doc => doc.saving)) {
        e.preventDefault();
        this.closingMain = false;
        this.focus();
      }
    });
    win.once('closed', () => { this.window = undefined; this.ready = false; this.docs.clear();
      if (this.closingMain && !this.main.isDestroyed()) setImmediate(() => { if (!this.main.isDestroyed()) this.main.close(); });
      this.closingMain = false;
    });
    win.once('ready-to-show', () => { if (restored.isMaximized) win.maximize(); this.focus(); });
    const loading = this.devUrl ? win.loadURL(this.devUrl + '#editor')
      : win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'editor' });
    void loading.catch(() => { if (!win.isDestroyed()) { dialog.showErrorBox('Editor', 'Não foi possível carregar a janela do editor.'); win.destroy(); } });
  }

  closeBeforeExit() {
    if (!this.window) return true;
    this.focus();
    this.closingMain = true;
    this.window.close();
    return false;
  }

  checkSession(id: unknown) {
    if ([...this.docs.values()].some(d => d.dto.sessionId === id) ||
        [...this.opening.keys()].some(key => key.startsWith(String(id) + '\0'))) {
      this.focus();
      throw new ValidationError('Feche as abas deste servidor no editor antes de encerrar a sessão SFTP.');
    }
  }

  checkOwner(owner: SenderLike) {
    if ([...this.docs.values()].some(d => d.owner === owner) || [...this.opening.values()].includes(owner)) {
      this.focus();
      return false;
    }
    return true;
  }

  async open(owner: SenderLike, sessionId: unknown, path: unknown) {
    if (((owner as unknown) !== this.main.webContents && !this.isFileOwner(owner)) || typeof sessionId !== 'string' || typeof path !== 'string' ||
        !posix.isAbsolute(path) || path.includes('\0') || path.split('/').includes('..')) throw new ValidationError('Arquivo inválido.');
    const target = posix.normalize(path);
    const fileName = posix.basename(target);
    const key = sessionId + '\0' + target;
    const existing = [...this.docs.values()].find(d => d.dto.sessionId === sessionId && d.dto.path === target);
    if (existing) {
      if (this.ready) this.window?.webContents.send(EDITOR_IPC.open, existing.dto);
      this.focus();
    } else if (!this.opening.has(key)) {
      if (this.docs.size + this.opening.size >= 32) throw new ValidationError('Feche uma aba do editor para abrir outro arquivo.');
      this.opening.set(key, owner);
      try {
        const { server, document, readOnly } = await this.hub.editDocument(owner, sessionId, target);
        const dto: EditorDocument = { id: randomUUID(), sessionId, server, path: target, fileName,
          text: document.text, eol: document.eol, bom: document.bom, ...(readOnly?{readOnly:true}:{}) };
        if (owner.isDestroyed?.()) throw new ValidationError('Sessão encerrada.');
        if (!this.window) this.create();
        this.docs.set(dto.id, { dto, save: document.save, saving: false, owner });
        if (this.ready) { this.window?.webContents.send(EDITOR_IPC.open, dto); this.focus(); }
      } finally { this.opening.delete(key); }
    }
    return { fileName, opened: true, editor: true };
  }
}
