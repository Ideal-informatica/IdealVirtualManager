import { runDocker } from '@ivm/ssh';
import type { EsxiImportHistory } from './esxi-import-history';
import { createEsxiDatastoreHandler } from './esxi-datastore';
import { saveDockerBackup } from './docker-backup';
import type { DockerFilesWindow } from './docker-files-window';
import type { EsxiDatastoreWindows } from './esxi-datastore-window';
import type { EditorWindow } from './editor-window';
import { createAvailabilityCheck } from './ssh-availability';
import { IvmError } from '@ivm/core';
import type { Logger } from '@ivm/security';
import { IPC_CHANNELS, IPC_EVENTS, IPC_SEND, type IpcChannel, type IpcResult, type SftpProgressDTO } from '@ivm/shared';
import type { ConsoleWindows } from './console-window';
import type { ConsoleHub, SenderLike } from './console-hub';
import type { SshHub } from './ssh-hub';
import type { SftpHub } from './sftp-hub';

import { extname, posix } from 'node:path';
import type { SshService } from '@ivm/service';
import type { IvmService } from '@ivm/service';

export interface IpcEventLike { senderFrame?: { url: string } | null; sender?: SenderLike }
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, payload?: unknown) => unknown): void;
  /** mensagens sem resposta (teclado/mouse do console): opcional nos testes */
  on?(channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => void): void;
}
export interface IpcExtras {
  esxiImportHistory?: EsxiImportHistory;
  dockerFiles?: Pick<DockerFilesWindow, 'open' | 'isOwner' | 'allows'>;
  esxiDatastoreWindows?: Pick<EsxiDatastoreWindows, 'open' | 'isOwner' | 'allows' | 'context' | 'run'>;
  editor?: Pick<EditorWindow, 'open' | 'checkSession'>;
  consoleWindows?: Pick<ConsoleWindows,'open'|'context'|'isOwner'|'allows'|'select'|'closeTab'|'detach'|'fullscreen'>;
  hub: ConsoleHub;
  ssh: SshService;
  sshHub: SshHub;
  sftpHub: SftpHub;
  dialogs: { chooseVmPackage?(defaultPath?:string): Promise<{ canceled: boolean; filePaths: string[] }>; chooseUploadFiles(): Promise<{ canceled: boolean; filePaths: string[] }>; chooseDownloadPath(defaultName: string): Promise<{ canceled: boolean; filePath?: string }>; chooseDownloadDirectory(): Promise<{ canceled: boolean; filePaths: string[] }>; confirmOverwrite(message: string): Promise<boolean>; openFile(localPath: string): Promise<string>; confirmExecutable(fileName: string): Promise<boolean> };
  clipboard: { read(): string | Promise<string>; write(text: string): void | Promise<void> };
}

export function toIpcError(err: unknown, logger: Logger): { code: string; message: string } {
  if (err instanceof IvmError) return { code: err.code, message: err.message };
  logger.error('erro inesperado no IPC', { err });
  return { code: 'INTERNAL', message: 'Erro interno inesperado. Consulte o log do aplicativo.' };
}

/** Registra os canais permitidos. Cada chamada: valida remetente → executa → devolve resultado tipado. */
export function registerIpcHandlers(
  ipc: IpcMainLike, service: IvmService, logger: Logger, isTrusted: (url: string | undefined) => boolean, extras?: IpcExtras,
): void {
  const need = <T,>(v: T | undefined): T => { if (!v) throw new IvmError('UNSUPPORTED_OPERATION', 'Recurso indisponível neste contexto.'); return v; };
  const checkAvailability = createAvailabilityCheck();
  const datastore=createEsxiDatastoreHandler(service,()=>need(extras).dialogs,extras?.esxiImportHistory);
  const routes: Record<IpcChannel, (payload: unknown, event: IpcEventLike) => unknown> = {
    [IPC_CHANNELS.connectionsList]: () => service.listConnections(),
    [IPC_CHANNELS.connectionsCreate]: (p) => service.createConnection(p),
    [IPC_CHANNELS.connectionsUpdate]: (p) => service.updateConnection(p),
    [IPC_CHANNELS.connectionsDelete]: (p) => service.deleteConnection(p),
    [IPC_CHANNELS.connectionsTest]: (p) => service.testConnection(p),
    [IPC_CHANNELS.inventoryGet]: () => service.getInventory(),
    [IPC_CHANNELS.dashboardGet]: () => service.getDashboard(),
    [IPC_CHANNELS.certificateProbe]: (p) => service.probeCertificate(p),
    [IPC_CHANNELS.certificateTrust]: (p) => service.trustCertificate(p),
    [IPC_CHANNELS.consoleWindowOpen]: (p,e) => need(need(extras).consoleWindows).open(need(e.sender),p),
    [IPC_CHANNELS.consoleWindowContext]: (_p,e) => need(need(extras).consoleWindows).context(need(e.sender)),
    [IPC_CHANNELS.vmRemove]: p => service.removeVm(p),
    [IPC_CHANNELS.consoleWindowSelect]: (p,e) => need(need(extras).consoleWindows).select(need(e.sender),p),
    [IPC_CHANNELS.consoleWindowClose]: (p,e) => need(need(extras).consoleWindows).closeTab(need(e.sender),p),
    [IPC_CHANNELS.consoleWindowDetach]: (p,e) => need(need(extras).consoleWindows).detach(need(e.sender),p),
    [IPC_CHANNELS.consoleFullscreen]: (p,e) => need(need(extras).consoleWindows).fullscreen(need(e.sender),p),
    [IPC_CHANNELS.consoleOpen]: (p, e) => {
      const owner=need(e.sender);
      const windows=extras?.consoleWindows;
      const restricted=windows?.isOwner(owner);
      return need(extras).hub.openSession(owner,p,()=>!restricted||!!windows?.allows(owner,IPC_CHANNELS.consoleOpen,p));
    },
    [IPC_CHANNELS.consoleGuestClipboard]: (p,e)=>{
      const owner=need(e.sender),x=need(extras),windows=x.consoleWindows;
      const restricted=windows?.isOwner(owner);
      return x.hub.guestClipboard(owner,p,x.clipboard,()=>!restricted||!!windows?.allows(owner,IPC_CHANNELS.consoleGuestClipboard,p));
    },
    [IPC_CHANNELS.sshAvailability]: (id) => checkAvailability(need(extras).ssh.list(), id),
    [IPC_CHANNELS.dockerFilesOpen]: (p, e) => need(need(extras).dockerFiles).open(need(e.sender), p),
    [IPC_CHANNELS.docker]: async payload => {
      const req = payload as Record<string, unknown>;
      if (!req || typeof req.profileId !== "string") throw new IvmError("VALIDATION", "Perfil SSH inválido.");
      const plan = await need(extras).ssh.prepareSystemInfo({ profileId: req.profileId });
      if (req.action === 'backupContainer' || req.action === 'backupHost' || req.action === 'backupService')
        return saveDockerBackup(plan, req.action, req.id, req.spec, need(extras).dialogs.chooseDownloadPath);
      return runDocker(plan, req.action, req.id, req.replicas, req.spec);
    },
    [IPC_CHANNELS.sshProfilesList]: () => need(extras).ssh.list(),
    [IPC_CHANNELS.sshProfileCreate]: (p) => need(extras).ssh.create(p),
    [IPC_CHANNELS.sshProfileUpdate]: (p) => need(extras).ssh.update(p),
    [IPC_CHANNELS.sshProfileDelete]: (p) => need(extras).ssh.delete(p),
    [IPC_CHANNELS.sshHostKeyProbe]: (p) => need(extras).ssh.probeHostKey(p),
    [IPC_CHANNELS.sshHostKeyTrust]: (p) => need(extras).ssh.trustHostKey(p),
    [IPC_CHANNELS.sshOpen]: (p, e) => need(extras).sshHub.openSession(need(e.sender), p),
    [IPC_CHANNELS.sshMonitor]: (id, e) => need(extras).sshHub.monitor(need(e.sender), id),
    [IPC_CHANNELS.sshSystemInfo]: (p) => need(extras).sshHub.getSystemInfo(p),
    [IPC_CHANNELS.sshCredentialsList]: () => need(extras).ssh.listCredentials(),
    [IPC_CHANNELS.sshCredentialCreate]: (p) => need(extras).ssh.createCredential(p),
    [IPC_CHANNELS.sshCredentialUpdate]: (p) => need(extras).ssh.updateCredential(p),
    [IPC_CHANNELS.sshCredentialDelete]: (p) => need(extras).ssh.deleteCredential(p),
    [IPC_CHANNELS.sftpOpen]: (p, e) => need(extras).sftpHub.openSession(need(e.sender), p),
    [IPC_CHANNELS.sftpList]: (p, e) => { const o = p as Record<string, unknown>; return need(extras).sftpHub.list(need(e.sender), o['sessionId'], o['path']); },
    [IPC_CHANNELS.sftpMkdir]: (p, e) => { const o = p as Record<string, unknown>; return need(extras).sftpHub.mkdir(need(e.sender), o['sessionId'], o['path'], o['name']); },
    [IPC_CHANNELS.sftpRename]: (p, e) => { const o = p as Record<string, unknown>; return need(extras).sftpHub.rename(need(e.sender), o['sessionId'], o['path'], o['newName']); },
    [IPC_CHANNELS.sftpMove]: (p, e) => { const o = p as Record<string, unknown>; return need(extras).sftpHub.move(need(e.sender), o['sessionId'], o['paths'], o['destinationPath']); },
    [IPC_CHANNELS.sftpDelete]: (p, e) => { const o = p as Record<string, unknown>; return need(extras).sftpHub.remove(need(e.sender), o['sessionId'], o['path'], o['kind']); },
    [IPC_CHANNELS.sftpUploadDropped]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const files = o['files'];
      if (!Array.isArray(files) || files.length < 1 || files.length > 100 || files.some((path) => typeof path !== 'string')) {
        throw new IvmError('VALIDATION', 'Arraste de 1 a 100 arquivos locais válidos.');
      }
      const owner = need(e.sender);
      const sessionId = typeof o['sessionId'] === 'string' ? o['sessionId'] : '';
      const progress = (data: Omit<SftpProgressDTO, 'sessionId'>) => {
        if (!(owner.isDestroyed?.() ?? false)) owner.send(IPC_EVENTS.sftpProgress, { sessionId, ...data } satisfies SftpProgressDTO);
      };
      try {
        return await need(extras).sftpHub.upload(owner, o['sessionId'], o['path'], files as string[], false, progress);
      } catch (err) {
        if (!(err instanceof IvmError) || !/Já existem no servidor:/i.test(err.message)) throw err;
        if (!await need(extras).dialogs.confirmOverwrite(err.message)) return { files: [], count: 0 };
        return need(extras).sftpHub.upload(owner, o['sessionId'], o['path'], files as string[], true, progress);
      }
    },
    [IPC_CHANNELS.sftpDragPrepare]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const owner = need(e.sender);
      const sessionId = typeof o['sessionId'] === 'string' ? o['sessionId'] : '';
      const progress = (data: Omit<SftpProgressDTO, 'sessionId'>) => {
        if (!(owner.isDestroyed?.() ?? false)) owner.send(IPC_EVENTS.sftpProgress, { sessionId, ...data } satisfies SftpProgressDTO);
      };
      const prepared = await need(extras).sftpHub.prepareFilesForDrag(owner, sessionId, o['paths'], progress);
      return { count: prepared.length };
    },
    [IPC_CHANNELS.sftpImagePreview]: async (p, e) => {
      const o = p as Record<string, unknown>;
      return need(extras).sftpHub.previewImage(need(e.sender), o['sessionId'], o['path']);
    },
    [IPC_CHANNELS.sftpOpenFile]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const path = o['path'];
      const externalMedia = typeof path === 'string' && /\.(?:png|jpe?g|webp|gif|bmp|ico|avif|pdf|mp[34]|wav|ogg|flac|mkv|mov|avi|docx?|xlsx?|pptx?|zip|7z|rar|tar|gz)$/i.test(path);
      if (!externalMedia) return need(need(extras).editor).open(need(e.sender), o['sessionId'], path);
      const openedFile = await need(extras).sftpHub.prepareFileOpen(need(e.sender), o['sessionId'], o['path']);
      const extension = extname(openedFile.fileName).toLowerCase();
      const executableExtensions = new Set(['.exe', '.com', '.bat', '.cmd', '.msi', '.msp', '.ps1', '.psm1', '.sh', '.bash', '.zsh', '.desktop', '.app', '.scr', '.jar', '.dll', '.so']);
      if (executableExtensions.has(extension) && !await need(extras).dialogs.confirmExecutable(openedFile.fileName)) {
        return { fileName: openedFile.fileName, opened: false };
      }
      const openError = await need(extras).dialogs.openFile(openedFile.localPath);
      if (openError) throw new Error(`O sistema não conseguiu abrir "${openedFile.fileName}": ${openError}`);
      return { fileName: openedFile.fileName, opened: true };
    },
    [IPC_CHANNELS.sftpUpload]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const selection = await need(extras).dialogs.chooseUploadFiles();
      if (selection.canceled || selection.filePaths.length === 0) return { files: [], count: 0 };
      const owner = need(e.sender);
      const sessionId = typeof o['sessionId'] === 'string' ? o['sessionId'] : '';
      const progress = (data: Omit<SftpProgressDTO, 'sessionId'>) => {
        if (!(owner.isDestroyed?.() ?? false)) owner.send(IPC_EVENTS.sftpProgress, { sessionId, ...data } satisfies SftpProgressDTO);
      };
      try {
        return await need(extras).sftpHub.upload(owner, o['sessionId'], o['path'], selection.filePaths, false, progress);
      } catch (err) {
        if (!(err instanceof IvmError) || !/Já existem no servidor:/i.test(err.message)) throw err;
        if (!await need(extras).dialogs.confirmOverwrite(err.message)) return { files: [], count: 0 };
        return need(extras).sftpHub.upload(owner, o['sessionId'], o['path'], selection.filePaths, true, progress);
      }
    },
    [IPC_CHANNELS.sftpDownload]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const remotePath = typeof o['path'] === 'string' ? o['path'] : 'download';
      const selection = await need(extras).dialogs.chooseDownloadPath(posix.basename(remotePath) || 'download');
      if (selection.canceled || !selection.filePath) return { files: [], count: 0 };
      const owner = need(e.sender);
      const sessionId = typeof o['sessionId'] === 'string' ? o['sessionId'] : '';
      const progress = (data: Omit<SftpProgressDTO, 'sessionId'>) => {
        if (!(owner.isDestroyed?.() ?? false)) owner.send(IPC_EVENTS.sftpProgress, { sessionId, ...data } satisfies SftpProgressDTO);
      };
      try {
        return await need(extras).sftpHub.download(owner, o['sessionId'], remotePath, selection.filePath, false, progress);
      } catch (err) {
        if (!(err instanceof IvmError) || !/O arquivo local já existe:/i.test(err.message)) throw err;
        if (!await need(extras).dialogs.confirmOverwrite(err.message)) return { files: [], count: 0 };
        return need(extras).sftpHub.download(owner, o['sessionId'], remotePath, selection.filePath, true, progress);
      }
    },
    [IPC_CHANNELS.sftpDownloadMany]: async (p, e) => {
      const o = p as Record<string, unknown>;
      const selection = await need(extras).dialogs.chooseDownloadDirectory();
      if (selection.canceled || selection.filePaths.length === 0) return { files: [], count: 0 };
      const directory = selection.filePaths[0]!;
      const owner = need(e.sender);
      const sessionId = typeof o['sessionId'] === 'string' ? o['sessionId'] : '';
      const progress = (data: Omit<SftpProgressDTO, 'sessionId'>) => {
        if (!(owner.isDestroyed?.() ?? false)) owner.send(IPC_EVENTS.sftpProgress, { sessionId, ...data } satisfies SftpProgressDTO);
      };
      try {
        return await need(extras).sftpHub.downloadMany(owner, o['sessionId'], o['paths'], directory, false, progress);
      } catch (err) {
        if (!(err instanceof IvmError) || !/Já existem na pasta local:/i.test(err.message)) throw err;
        if (!await need(extras).dialogs.confirmOverwrite(err.message)) return { files: [], count: 0 };
        return need(extras).sftpHub.downloadMany(owner, o['sessionId'], o['paths'], directory, true, progress);
      }
    },
    [IPC_CHANNELS.sftpClose]: (p, e) => { extras?.editor?.checkSession(p); need(extras).sftpHub.close(need(e.sender), p); return null; },
    [IPC_CHANNELS.clipboardRead]: () => need(extras).clipboard.read(),
    [IPC_CHANNELS.clipboardWrite]: async (p) => {
      if (typeof p !== 'string' || p.length > 1024 * 1024) throw new IvmError('VALIDATION', 'Texto inválido para a área de transferência.');
      await need(extras).clipboard.write(p);
      return null;
    },
    [IPC_CHANNELS.esxiDatastoreWindowOpen]: (p,e) => need(need(extras).esxiDatastoreWindows).open(need(e.sender),p),
    [IPC_CHANNELS.esxiDatastoreWindowContext]: (_p,e) => need(need(extras).esxiDatastoreWindows).context(need(e.sender)),
    [IPC_CHANNELS.esxiDatastore]: (p,e) => {
      const sender=need(e.sender);
      return extras?.esxiDatastoreWindows ? extras.esxiDatastoreWindows.run(sender,p,()=>datastore(sender,p)) : datastore(sender,p);
    },
    [IPC_CHANNELS.vmPower]: (p) => service.powerAction(p),
    [IPC_CHANNELS.vmDetails]: (p) => service.getVmDetails(p),
    [IPC_CHANNELS.vmDeviceOptions]: (p) => service.getVmDeviceOptions(p),
    [IPC_CHANNELS.vmEditOptions]: (p) => service.getVmEditOptions(p),
    [IPC_CHANNELS.vmEdit]: (p) => service.editVm(p),
    [IPC_CHANNELS.snapshotsList]: (p) => service.listSnapshots(p),
    [IPC_CHANNELS.snapshotsCreate]: (p) => service.createSnapshot(p),
    [IPC_CHANNELS.snapshotsRevert]: (p) => service.revertSnapshot(p),
    [IPC_CHANNELS.snapshotsDelete]: (p) => service.deleteSnapshot(p),
  };

  for (const [channel, route] of Object.entries(routes) as Array<[IpcChannel, (p: unknown, e: IpcEventLike) => unknown]>) {
    ipc.handle(channel, async (event, payload): Promise<IpcResult<unknown>> => {
      if (!isTrusted(event.senderFrame?.url) || (event.sender && extras?.dockerFiles?.isOwner(event.sender) && !extras.dockerFiles.allows(channel, payload)) ||
        (event.sender && extras?.esxiDatastoreWindows?.isOwner(event.sender) && !extras.esxiDatastoreWindows.allows(event.sender,channel,payload)) ||
        (event.sender && extras?.consoleWindows?.isOwner(event.sender) && !extras.consoleWindows.allows(event.sender,channel,payload))) {
        logger.warn('IPC recusado: remetente não confiável', { channel });
        return { ok: false, error: { code: 'PERMISSION', message: 'Origem não autorizada.' } };
      }
      try {
        return { ok: true, data: await route(payload, event) };
      } catch (err) {
        return { ok: false, error: toIpcError(err, logger) };
      }
    });
  }
}

/** Canais de envio sem resposta (entrada do console). Remetente verificado; payload validado dentro do hub. */
export function registerIpcSendHandlers(ipc: IpcMainLike, hub: ConsoleHub, isTrusted: (url: string | undefined) => boolean, sshHub?: SshHub, sftpHub?: SftpHub, dragIconPath?: string): void {
  const ok = (e: IpcEventLike) => isTrusted(e.senderFrame?.url) && e.sender;
  if (sshHub) {
    ipc.on?.(IPC_SEND.sshWrite, (e, id, data) => { if (ok(e)) sshHub.write(e.sender!, id, data); });
    ipc.on?.(IPC_SEND.sshResize, (e, id, c, r) => { if (ok(e)) sshHub.resize(e.sender!, id, c, r); });
    ipc.on?.(IPC_SEND.sshClose, (e, id) => { if (ok(e)) sshHub.close(e.sender!, id); });
  }
  if (sftpHub) {
    ipc.on?.(IPC_SEND.sftpDragOut, (event, sessionId, paths) => {
      if (!ok(event)) return;
      const sender = event.sender!;
      const session = typeof sessionId === 'string' ? sessionId : '';
      try {
        // O download foi concluído antes do gesto. Aqui só iniciamos o arraste nativo,
        // somente depois que o renderer detecta que o ponteiro saiu da janela; sem download no gesto.
        const files = sftpHub.getPreparedFilesForDrag(sender, session, paths);
        if (!files) throw new IvmError('UNSUPPORTED_OPERATION', 'O item ainda está sendo preparado para arrastar. Aguarde a preparação e tente novamente.');
        if (!sender.startDrag) throw new IvmError('UNSUPPORTED_OPERATION', 'O sistema não oferece arrastar arquivos para fora do aplicativo.');
        if (!dragIconPath) throw new IvmError('UNSUPPORTED_OPERATION', 'Ícone de transferência não está disponível.');
        sender.startDrag({ files, icon: dragIconPath });
        sender.send(IPC_EVENTS.sftpDragDone, session);
      } catch (error) {
        if (!(sender.isDestroyed?.() ?? false)) sender.send(IPC_EVENTS.sftpDragError, {
          sessionId: session,
          message: error instanceof Error ? error.message : 'Não foi possível iniciar o arraste dos arquivos.',
        });
      }
    });
  }
  ipc.on?.(IPC_SEND.consoleSend, (event, id, data) => { if (isTrusted(event.senderFrame?.url) && event.sender) hub.send(event.sender, id, data); });
  ipc.on?.(IPC_SEND.consoleClose, (event, id) => { if (isTrusted(event.senderFrame?.url) && event.sender) hub.close(event.sender, id); });
}
