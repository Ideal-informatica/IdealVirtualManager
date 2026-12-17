import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { ValidationError } from '@ivm/core';
import { basename, join, posix, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openSftp, type SftpChannel } from '@ivm/ssh';
import type { Logger } from '@ivm/security';
import type { SftpEntryDTO, SftpOpenDTO, SftpProgressDTO, SftpTransferResultDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

export interface SftpPlanner { prepareSftp(input: unknown): Promise<{ host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string; pin: string; title: string }> }
interface Session { channel: SftpChannel; owner: SenderLike; title: string }
type TransferProgress = (progress: Omit<SftpProgressDTO, 'sessionId'>) => void;
const MAX_SESSIONS = 8;
const TEMP_FILE_TTL_MS = 15 * 60 * 1000;
const text = (value: unknown, label: string, max = 4096): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new ValidationError(`${label} inválido.`);
  return value;
};
const safeName = (value: unknown): string => {
  const name = text(value, 'Nome', 255).trim();
  const hasControlCharacter = [...name].some((character) => character.charCodeAt(0) <= 0x1f);
  if (name === '.' || name === '..' || /[\\/]/.test(name) || hasControlCharacter) {
    throw new ValidationError('Informe apenas um nome, sem barras ou caracteres de controle.');
  }
  return name;
};
const remote = (value: unknown): string => text(value, 'Caminho remoto');

/** Mantém canais SFTP no processo principal; o renderer nunca recebe credenciais nem caminhos locais. */
export class SftpHub {
  private readonly sessions = new Map<string, Session>();
  private readonly temporaryDirectories = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private readonly service: SftpPlanner,
    private readonly logger: Logger,
    private readonly open: typeof openSftp = openSftp,
  ) {}

  async openSession(owner: SenderLike, input: unknown): Promise<SftpOpenDTO> {
    if (this.sessions.size >= MAX_SESSIONS) throw new ValidationError('Limite de sessões SFTP abertas atingido.');
    const plan = await this.service.prepareSftp(input);
    const id = randomUUID();
    const channel = await this.open({ host: plan.host, port: plan.port, username: plan.username, pin: plan.pin,
      ...(plan.password !== undefined ? { password: plan.password } : {}),
      ...(plan.privateKey !== undefined ? { privateKey: plan.privateKey } : {}),
      ...(plan.passphrase !== undefined ? { passphrase: plan.passphrase } : {}) });
    this.sessions.set(id, { channel, owner, title: plan.title });
    this.logger.info('sessão SFTP aberta', { sessionId: id, host: plan.host, user: plan.username });
    return { id, currentPath: channel.home, server: plan.title };
  }

  private own(owner: SenderLike, value: unknown): Session {
    const id = typeof value === 'string' ? value : '';
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner || (owner.isDestroyed?.() ?? false)) throw new ValidationError('Sessão SFTP inválida ou encerrada.');
    return session;
  }
  async list(owner: SenderLike, id: unknown, path: unknown): Promise<SftpEntryDTO[]> {
    const session = this.own(owner, id);
    return session.channel.list(remote(path));
  }
  async mkdir(owner: SenderLike, id: unknown, path: unknown, name: unknown): Promise<null> {
    const session = this.own(owner, id);
    await session.channel.mkdir(posix.join(remote(path), safeName(name)));
    return null;
  }
  async rename(owner: SenderLike, id: unknown, path: unknown, newName: unknown): Promise<null> {
    const session = this.own(owner, id);
    const source = remote(path);
    await session.channel.rename(source, posix.join(posix.dirname(source), safeName(newName)));
    return null;
  }
  async remove(owner: SenderLike, id: unknown, path: unknown, kind: unknown): Promise<null> {
    const session = this.own(owner, id);
    if (kind !== 'file' && kind !== 'directory') throw new ValidationError('Tipo de item inválido para exclusão.');
    await session.channel.remove(remote(path), kind);
    return null;
  }
  async upload(owner: SenderLike, id: unknown, path: unknown, localPaths: string[], overwrite = false, progress?: TransferProgress): Promise<SftpTransferResultDTO> {
    const session = this.own(owner, id);
    if (!Array.isArray(localPaths) || localPaths.length < 1 || localPaths.length > 100) throw new ValidationError('Seleção de arquivos inválida.');
    const dir = remote(path);
    const entries = await Promise.all(localPaths.map(async (value) => {
      const local = text(value, 'Arquivo local', 4096);
      let details;
      try { details = await stat(local); } catch { throw new ValidationError(`Arquivo local não encontrado: ${basename(local)}.`); }
      if (!details.isFile()) throw new ValidationError(`Somente arquivos podem ser enviados por SFTP: ${basename(local)}.`);
      const fileName = safeName(posix.basename(local.replace(/\\/g, '/')));
      return { local, fileName, target: posix.join(dir, fileName) };
    }));
    const names = entries.map((entry) => entry.fileName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) throw new ValidationError('A seleção contém arquivos locais com nomes repetidos. Envie-os em lotes separados.');

    // Pré-valida todos os conflitos antes de transferir qualquer arquivo. Assim, a confirmação
    // nativa pode repetir o lote sem deixar uma transferência parcial no servidor.
    const conflicts: string[] = [];
    for (const entry of entries) if (await session.channel.exists(entry.target)) conflicts.push(entry.fileName);
    if (conflicts.length && !overwrite) throw new ValidationError(`Já existem no servidor: ${conflicts.slice(0, 8).join(', ')}${conflicts.length > 8 ? ` e mais ${conflicts.length - 8}` : ''}.`);

    const files: string[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      await session.channel.upload(entry.local, entry.target, overwrite, (transferredBytes, totalBytes) => progress?.({
        direction: 'upload', fileName: entry.fileName, transferredBytes, totalBytes, fileIndex: index + 1, fileCount: entries.length,
      }));
      files.push(entry.fileName);
    }
    this.logger.info('upload SFTP concluído', { sessionId: id, count: files.length });
    return { files, count: files.length };
  }
  async download(owner: SenderLike, id: unknown, path: unknown, localPath: string, overwrite = false, progress?: TransferProgress): Promise<SftpTransferResultDTO> {
    const session = this.own(owner, id);
    const source = remote(path);
    const target = text(localPath, 'Destino local', 4096);
    if (!overwrite) {
      try { await access(target); throw new ValidationError(`O arquivo local já existe: ${basename(target)}.`); }
      catch (err) { if (err instanceof ValidationError) throw err; }
    }
    const fileName = posix.basename(source);
    await session.channel.download(source, target, overwrite, (transferredBytes, totalBytes) => progress?.({
      direction: 'download', fileName, transferredBytes, totalBytes, fileIndex: 1, fileCount: 1,
    }));
    this.logger.info('download SFTP concluído', { sessionId: id, file: fileName });
    return { files: [fileName], count: 1 };
  }
  async downloadMany(owner: SenderLike, id: unknown, paths: unknown, localDirectory: unknown, overwrite = false, progress?: TransferProgress): Promise<SftpTransferResultDTO> {
    const session = this.own(owner, id);
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100) throw new ValidationError('Selecione de 1 a 100 arquivos para baixar.');
    const directory = resolve(text(localDirectory, 'Pasta de destino local', 4096));
    let directoryStat;
    try { directoryStat = await stat(directory); } catch { throw new ValidationError('A pasta de destino local não existe ou não pode ser acessada.'); }
    if (!directoryStat.isDirectory()) throw new ValidationError('O destino selecionado não é uma pasta.');

    const entries = paths.map((value) => {
      const source = remote(value);
      const fileName = safeName(posix.basename(source));
      return { source, fileName, target: join(directory, fileName) };
    });
    const names = entries.map((entry) => entry.fileName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) throw new ValidationError('A seleção contém nomes de arquivos repetidos.');

    const conflicts: string[] = [];
    for (const entry of entries) {
      try { await access(entry.target); conflicts.push(entry.fileName); }
      catch { /* arquivo ainda não existe */ }
    }
    if (conflicts.length && !overwrite) throw new ValidationError(`Já existem na pasta local: ${conflicts.slice(0, 8).join(', ')}${conflicts.length > 8 ? ` e mais ${conflicts.length - 8}` : ''}.`);

    const files: string[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      await session.channel.download(entry.source, entry.target, overwrite, (transferredBytes, totalBytes) => progress?.({
        direction: 'download', fileName: entry.fileName, transferredBytes, totalBytes, fileIndex: index + 1, fileCount: entries.length,
      }));
      files.push(entry.fileName);
    }
    this.logger.info('download SFTP em lote concluído', { sessionId: id, count: files.length });
    return { files, count: files.length };
  }

  private retainTemporaryDirectory(directory: string): void {
    const timer = setTimeout(() => {
      this.temporaryDirectories.delete(directory);
      void rm(directory, { recursive: true, force: true });
    }, TEMP_FILE_TTL_MS);
    timer.unref?.();
    this.temporaryDirectories.set(directory, timer);
  }

  /** Prepara cópias temporárias de arquivos remotos para o recurso nativo de arrastar para fora do aplicativo. */
  async prepareFilesForDrag(owner: SenderLike, id: unknown, paths: unknown, progress?: TransferProgress): Promise<string[]> {
    const session = this.own(owner, id);
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50 || paths.some((value) => typeof value !== 'string')) {
      throw new ValidationError('Selecione de 1 a 50 arquivos remotos para arrastar.');
    }

    const entries = paths.map((value) => {
      const source = posix.normalize(remote(value));
      if (!source.startsWith('/') || source === '/') throw new ValidationError('Caminho remoto inválido para arrastar.');
      return { source, fileName: safeName(posix.basename(source)) };
    });
    const names = entries.map((entry) => entry.fileName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) throw new ValidationError('A seleção contém arquivos com nomes repetidos. Arraste-os em grupos separados.');

    // Confirma no servidor que todos os caminhos selecionados são arquivos, não diretórios.
    for (const entry of entries) {
      const siblings = await session.channel.list(posix.dirname(entry.source));
      const remoteEntry = siblings.find((candidate) => posix.normalize(candidate.path) === entry.source);
      if (!remoteEntry || remoteEntry.kind !== 'file') throw new ValidationError(`O item remoto não é um arquivo disponível: ${entry.fileName}.`);
    }

    const directory = await mkdtemp(join(tmpdir(), 'ideal-vm-sftp-drag-'));
    const localPaths: string[] = [];
    try {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]!;
        const localPath = join(directory, entry.fileName);
        await session.channel.download(entry.source, localPath, false, (transferredBytes, totalBytes) => progress?.({
          direction: 'download', fileName: entry.fileName, transferredBytes, totalBytes, fileIndex: index + 1, fileCount: entries.length,
        }));
        localPaths.push(localPath);
      }
      this.retainTemporaryDirectory(directory);
      this.logger.info('arquivos preparados para arrastar do SFTP', { sessionId: id, count: localPaths.length });
      return localPaths;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  /** Baixa uma cópia temporária para abrir no aplicativo associado do sistema operacional. */
  async prepareFileOpen(owner: SenderLike, id: unknown, path: unknown): Promise<{ localPath: string; fileName: string }> {
    const session = this.own(owner, id);
    const source = remote(path);
    const fileName = safeName(posix.basename(source));
    const directory = await mkdtemp(join(tmpdir(), 'ideal-vm-sftp-open-'));
    const localPath = join(directory, fileName);
    try {
      await session.channel.download(source, localPath, false);
      this.retainTemporaryDirectory(directory);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    this.logger.info('arquivo remoto preparado para abertura local', { sessionId: id, fileName });
    return { localPath, fileName };
  }

  close(owner: SenderLike, id: unknown): void {
    const session = this.sessions.get(typeof id === 'string' ? id : '');
    if (!session || session.owner !== owner) return;
    this.sessions.delete(id as string);
    session.channel.close();
  }
  closeAll(): void {
    for (const [id, session] of this.sessions) { this.sessions.delete(id); session.channel.close(); }
    for (const [directory, timer] of this.temporaryDirectories) {
      clearTimeout(timer);
      void rm(directory, { recursive: true, force: true });
      this.temporaryDirectories.delete(directory);
    }
  }
}
