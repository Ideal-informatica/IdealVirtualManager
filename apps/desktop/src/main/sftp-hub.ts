import { randomUUID } from 'node:crypto';
import { access, mkdir as mkdirLocal, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { ValidationError } from '@ivm/core';
import { basename, join, posix, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openDockerFiles, openSftp, validateDockerStorage, type SftpChannel } from '@ivm/ssh';
import type { Logger } from '@ivm/security';
import type { SftpEntryDTO, SftpImagePreviewDTO, SftpOpenDTO, SftpProgressDTO, SftpTransferResultDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

export interface SftpPlanner { prepareSftp(input: unknown): Promise<{ host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string; pin: string; title: string }> }
interface Session { channel: SftpChannel; owner: SenderLike; title: string }
type TransferProgress = (progress: Omit<SftpProgressDTO, 'sessionId'>) => void;
const MAX_SESSIONS = 8;
const TEMP_FILE_TTL_MS = 15 * 60 * 1000;
const MAX_IMAGE_PREVIEW_BYTES = 4 * 1024 * 1024;
const IMAGE_MIME_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif' };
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
const localDragName = (value: unknown): string => {
  const name = safeName(value);
  const reservedWindowsName = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
  if (/[<>:"/\\|?*]/.test(name) || /[ .]$/.test(name) || reservedWindowsName.test(name)) {
    throw new ValidationError(`O nome "${name}" não pode ser copiado para uma pasta do Windows.`);
  }
  return name;
};

/** Mantém canais SFTP no processo principal; o renderer nunca recebe credenciais nem caminhos locais. */
export class SftpHub {
  private readonly sessions = new Map<string, Session>();
  private readonly temporaryDirectories = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly preparedDrags = new Map<string, { owner: SenderLike; directory: string; localPaths: string[] }>();
  constructor(
    private readonly service: SftpPlanner,
    private readonly logger: Logger,
    private readonly open: typeof openSftp = openSftp,
  ) {}

  async openSession(owner: SenderLike, input: unknown): Promise<SftpOpenDTO> {
    if (this.sessions.size >= MAX_SESSIONS) throw new ValidationError('Limite de sessões SFTP abertas atingido.');
    const plan = await this.service.prepareSftp(input);
    const id = randomUUID();
    const options = { host: plan.host, port: plan.port, username: plan.username, pin: plan.pin,
      ...(plan.password !== undefined ? { password: plan.password } : {}),
      ...(plan.privateKey !== undefined ? { privateKey: plan.privateKey } : {}),
      ...(plan.passphrase !== undefined ? { passphrase: plan.passphrase } : {}) };
    const containerId = (input as { containerId?: unknown } | null)?.containerId;
    if (containerId !== undefined && (typeof containerId !== 'string' || !/^[a-f0-9]{64}$/.test(containerId))) throw new ValidationError('ID de container inválido.');
    const rawStorage = (input as { dockerStorage?: unknown } | null)?.dockerStorage;
    if (containerId !== undefined && rawStorage !== undefined) throw new ValidationError('Escolha apenas uma origem Docker.');
    const storage = rawStorage === undefined ? undefined : validateDockerStorage(rawStorage);
    const channel = storage ? await openDockerFiles(options, storage) : containerId === undefined ? await this.open(options) : await openDockerFiles(options, containerId);
    const title = storage ? plan.title + ' · ' + storage.kind + ' ' + storage.id.slice(0,32)
      : typeof containerId === 'string' ? plan.title + ' · container ' + containerId.slice(0,12) : plan.title;
    if (owner.isDestroyed?.() || this.sessions.size >= MAX_SESSIONS) {
      channel.close();
      throw new ValidationError('Sessão encerrada ou limite de sessões atingido.');
    }
    this.sessions.set(id, { channel, owner, title });
    this.logger.info('sessão SFTP aberta', { sessionId: id, host: plan.host, user: plan.username });
    return { id, currentPath: channel.home, server: title, ...(channel.readOnly?{readOnly:true}:{}) };
  }

  private own(owner: SenderLike, value: unknown): Session {
    const id = typeof value === 'string' ? value : '';
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner || (owner.isDestroyed?.() ?? false)) throw new ValidationError('Sessão SFTP inválida ou encerrada.');
    return session;
  }
  private dragCacheKey(id: string, paths: string[]): string {
    return `${id}\0${paths.map((value) => posix.normalize(remote(value))).sort().join('\0')}`;
  }
  /** Invalida cópias preparadas quando a árvore remota muda, evitando exportar conteúdo antigo. */
  private invalidatePreparedDrags(id: string): void {
    for (const key of this.preparedDrags.keys()) if (key.startsWith(`${id}\0`)) this.preparedDrags.delete(key);
  }
  getPreparedFilesForDrag(owner: SenderLike, id: unknown, paths: unknown): string[] | null {
    this.own(owner, id);
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50 || paths.some((value) => typeof value !== 'string')) return null;
    const key = this.dragCacheKey(id as string, paths as string[]);
    const prepared = this.preparedDrags.get(key);
    if (!prepared || prepared.owner !== owner || (owner.isDestroyed?.() ?? false)) return null;
    return [...prepared.localPaths];
  }
  async list(owner: SenderLike, id: unknown, path: unknown): Promise<SftpEntryDTO[]> {
    const session = this.own(owner, id);
    return session.channel.list(remote(path));
  }
  async mkdir(owner: SenderLike, id: unknown, path: unknown, name: unknown): Promise<null> {
    const session = this.own(owner, id);
    if (session.channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
    await session.channel.mkdir(posix.join(remote(path), safeName(name)));
    this.invalidatePreparedDrags(id as string);
    return null;
  }
  async rename(owner: SenderLike, id: unknown, path: unknown, newName: unknown): Promise<null> {
    const session = this.own(owner, id);
    if (session.channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
    const source = remote(path);
    await session.channel.rename(source, posix.join(posix.dirname(source), safeName(newName)));
    this.invalidatePreparedDrags(id as string);
    return null;
  }
  async move(owner: SenderLike, id: unknown, paths: unknown, destinationPath: unknown): Promise<SftpTransferResultDTO> {
    const session = this.own(owner, id);
    if (session.channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100 || paths.some((value) => typeof value !== 'string')) {
      throw new ValidationError('Selecione de 1 a 100 arquivos ou pastas remotos para mover.');
    }
    const destination = posix.normalize(remote(destinationPath));
    if (!destination.startsWith('/') || destination === '.') throw new ValidationError('Pasta de destino remota inválida.');

    // Listar o destino confirma que ele existe e é uma pasta antes de iniciar a movimentação.
    await session.channel.list(destination);

    const entries = paths.map((value) => {
      const source = posix.normalize(remote(value));
      if (!source.startsWith('/') || source === '/') throw new ValidationError('Caminho remoto inválido para mover.');
      const itemName = safeName(posix.basename(source));
      return { source, itemName, sourceDirectory: posix.dirname(source), target: posix.join(destination, itemName) };
    });
    const names = entries.map((entry) => entry.itemName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) throw new ValidationError('A seleção contém itens com nomes repetidos. Arraste-os em grupos separados.');
    // Não permite arrastar uma pasta para dentro dela mesma ou de uma subpasta sua.
    const parentEntries = new Map<string, Awaited<ReturnType<typeof session.channel.list>>>();
    const validatedEntries = [] as Array<(typeof entries)[number] & { kind: 'file' | 'directory' }>;
    for (const entry of entries) {
      if (!parentEntries.has(entry.sourceDirectory)) parentEntries.set(entry.sourceDirectory, await session.channel.list(entry.sourceDirectory));
      const siblings = parentEntries.get(entry.sourceDirectory)!;
      const found = siblings.find((candidate) => posix.normalize(candidate.path) === entry.source);
      if (!found || (found.kind !== 'file' && found.kind !== 'directory')) {
        throw new ValidationError(`O item remoto não é um arquivo ou pasta disponível: ${entry.itemName}.`);
      }
      if (found.kind === 'directory' && (destination === entry.source || destination.startsWith(`${entry.source}/`))) {
        throw new ValidationError(`Não é possível mover a pasta "${entry.itemName}" para dentro dela mesma.`);
      }
      if (posix.dirname(entry.source) === destination) {
        throw new ValidationError(`O item já está na pasta de destino: ${entry.itemName}.`);
      }
      validatedEntries.push({ ...entry, kind: found.kind });
    }

    const conflicts: string[] = [];
    for (const entry of validatedEntries) if (await session.channel.exists(entry.target)) conflicts.push(entry.itemName);
    if (conflicts.length) throw new ValidationError(`Já existem no destino: ${conflicts.slice(0, 8).join(', ')}${conflicts.length > 8 ? ` e mais ${conflicts.length - 8}` : ''}.`);

    const moved: string[] = [];
    try {
      for (const entry of validatedEntries) {
        // SFTP rename move arquivos e diretórios no próprio servidor, sem download/reupload.
        await session.channel.rename(entry.source, entry.target);
        moved.push(entry.itemName);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'erro desconhecido';
      if (moved.length) throw new ValidationError(`${moved.length} item(ns) foram movidos, mas a transferência foi interrompida: ${detail}`);
      throw error;
    }
    this.invalidatePreparedDrags(id as string);
    this.logger.info('movimentação SFTP concluída', { sessionId: id, count: moved.length, destination });
    return { files: moved, count: moved.length };
  }

  async remove(owner: SenderLike, id: unknown, path: unknown, kind: unknown): Promise<null> {
    const session = this.own(owner, id);
    if (session.channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
    if (kind !== 'file' && kind !== 'directory') throw new ValidationError('Tipo de item inválido para exclusão.');
    await session.channel.remove(remote(path), kind);
    this.invalidatePreparedDrags(id as string);
    return null;
  }
  async upload(owner: SenderLike, id: unknown, path: unknown, localPaths: string[], overwrite = false, progress?: TransferProgress): Promise<SftpTransferResultDTO> {
    const session = this.own(owner, id);
    if (session.channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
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
    this.invalidatePreparedDrags(id as string);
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
      for (const [key, prepared] of this.preparedDrags) if (prepared.directory === directory) this.preparedDrags.delete(key);
      void rm(directory, { recursive: true, force: true });
    }, TEMP_FILE_TTL_MS);
    timer.unref?.();
    this.temporaryDirectories.set(directory, timer);
  }

  /** Prepara arquivos e pastas remotos para arrastar diretamente ao sistema operacional. */
  async prepareFilesForDrag(owner: SenderLike, id: unknown, paths: unknown, progress?: TransferProgress): Promise<string[]> {
    const session = this.own(owner, id);
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50 || paths.some((value) => typeof value !== 'string')) {
      throw new ValidationError('Selecione de 1 a 50 arquivos ou pastas remotos para arrastar.');
    }

    const entries = paths.map((value) => {
      const source = posix.normalize(remote(value));
      if (!source.startsWith('/') || source === '/') throw new ValidationError('Caminho remoto inválido para arrastar.');
      return { source, itemName: localDragName(posix.basename(source)), sourceDirectory: posix.dirname(source) };
    });
    const names = entries.map((entry) => entry.itemName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) throw new ValidationError('A seleção contém itens com nomes repetidos. Arraste-os em grupos separados.');
    const cacheKey = this.dragCacheKey(id as string, entries.map((entry) => entry.source));
    const cached = this.preparedDrags.get(cacheKey);
    if (cached?.owner === owner && !(owner.isDestroyed?.() ?? false)) return [...cached.localPaths];
    for (let index = 0; index < entries.length; index += 1) {
      for (let other = index + 1; other < entries.length; other += 1) {
        if (entries[other]!.source.startsWith(`${entries[index]!.source}/`) || entries[index]!.source.startsWith(`${entries[other]!.source}/`)) {
          throw new ValidationError('Não selecione uma pasta junto com um item que já esteja dentro dela.');
        }
      }
    }

    const parentEntries = new Map<string, Awaited<ReturnType<typeof session.channel.list>>>();
    const validatedEntries = [] as Array<(typeof entries)[number] & { kind: 'file' | 'directory' }>;
    for (const entry of entries) {
      if (!parentEntries.has(entry.sourceDirectory)) parentEntries.set(entry.sourceDirectory, await session.channel.list(entry.sourceDirectory));
      const siblings = parentEntries.get(entry.sourceDirectory)!;
      const found = siblings.find((candidate) => posix.normalize(candidate.path) === entry.source);
      if (!found || (found.kind !== 'file' && found.kind !== 'directory')) {
        throw new ValidationError(`O item remoto não é um arquivo ou pasta disponível: ${entry.itemName}.`);
      }
      validatedEntries.push({ ...entry, kind: found.kind });
    }

    const directory = await mkdtemp(join(tmpdir(), 'ideal-vm-sftp-drag-'));
    const localPaths: string[] = [];
    let copiedEntries = 0;
    let copiedFiles = 0;
    const maxTreeEntries = 10000;
    const maxDepth = 64;

    const copyDirectory = async (remoteDirectory: string, localDirectory: string, depth: number): Promise<void> => {
      if (depth > maxDepth) throw new ValidationError(`A pasta excede o limite de profundidade de ${maxDepth} níveis.`);
      await mkdirLocal(localDirectory, { recursive: true });
      const children = await session.channel.list(remoteDirectory);
      const childNames = new Set<string>();
      for (const child of children) {
        copiedEntries += 1;
        if (copiedEntries > maxTreeEntries) throw new ValidationError(`A pasta excede o limite de ${maxTreeEntries} itens para arrastar.`);

        const childPath = posix.normalize(remote(child.path));
        const relative = posix.relative(posix.normalize(remoteDirectory), childPath);
        // A listagem deve conter somente filhos diretos. Isso impede traversal por nomes/caminhos malformados.
        if (!relative || relative === '..' || relative.startsWith('../') || relative.startsWith('/') || relative.includes('/')) {
          throw new ValidationError(`Caminho inesperado retornado pelo servidor SFTP: ${child.path}.`);
        }
        const childName = localDragName(posix.basename(childPath));
        const normalizedName = childName.toLocaleLowerCase();
        if (childNames.has(normalizedName)) throw new ValidationError(`A pasta contém nomes que entram em conflito no Windows: ${childName}.`);
        childNames.add(normalizedName);
        const localChildPath = join(localDirectory, childName);

        if (child.kind === 'directory') {
          await mkdirLocal(localChildPath, { recursive: true });
          await copyDirectory(childPath, localChildPath, depth + 1);
        } else if (child.kind === 'file') {
          copiedFiles += 1;
          await session.channel.download(childPath, localChildPath, false, (transferredBytes, totalBytes) => progress?.({
            direction: 'download', fileName: childName, transferredBytes, totalBytes, fileIndex: 1, fileCount: 1,
          }));
        } else {
          // Links simbólicos não são seguidos: isso evita copiar conteúdo externo à pasta selecionada.
          throw new ValidationError(`A pasta contém um link simbólico ou item não suportado: ${childName}.`);
        }
      }
    };

    try {
      for (const entry of validatedEntries) {
        const localPath = join(directory, entry.itemName);
        if (entry.kind === 'directory') {
          await mkdirLocal(localPath, { recursive: true });
          await copyDirectory(entry.source, localPath, 1);
        } else {
          await session.channel.download(entry.source, localPath, false, (transferredBytes, totalBytes) => progress?.({
            direction: 'download', fileName: entry.itemName, transferredBytes, totalBytes, fileIndex: 1, fileCount: 1,
          }));
          copiedFiles += 1;
        }
        localPaths.push(localPath);
      }
      this.retainTemporaryDirectory(directory);
      this.preparedDrags.set(cacheKey, { owner, directory, localPaths: [...localPaths] });
      this.logger.info('itens preparados para arrastar do SFTP', { sessionId: id, count: localPaths.length, files: copiedFiles, entries: copiedEntries });
      return localPaths;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  /** Gera miniaturas locais somente para imagens pequenas; não expõe caminhos locais ao renderer. */
  async previewImage(owner: SenderLike, id: unknown, path: unknown): Promise<SftpImagePreviewDTO> {
    const session = this.own(owner, id);
    const source = posix.normalize(remote(path));
    const extension = posix.extname(source).toLocaleLowerCase();
    const mimeType = IMAGE_MIME_TYPES[extension];
    if (!mimeType) throw new ValidationError('Somente imagens compatíveis podem ser exibidas como miniatura.');
    const siblings = await session.channel.list(posix.dirname(source));
    const entry = siblings.find((candidate) => posix.normalize(candidate.path) === source);
    if (!entry || entry.kind !== 'file') throw new ValidationError('A imagem remota não está disponível.');
    if (entry.size > MAX_IMAGE_PREVIEW_BYTES) throw new ValidationError('A imagem excede o limite de 4 MB para miniaturas.');

    const directory = await mkdtemp(join(tmpdir(), 'ideal-vm-sftp-preview-'));
    const localPath = join(directory, safeName(posix.basename(source)));
    try {
      await session.channel.download(source, localPath, false);
      const content = await readFile(localPath);
      if (content.byteLength > MAX_IMAGE_PREVIEW_BYTES) throw new ValidationError('A imagem excede o limite de 4 MB para miniaturas.');
      return { dataUrl: `data:${mimeType};base64,${content.toString('base64')}` };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /** Baixa uma cópia temporária para abrir no aplicativo associado do sistema operacional. */
  async editDocument(owner: SenderLike, id: string, path: string) {
    const session = this.own(owner, id);
    const channel = session.channel;
    if (!channel.editText) throw new ValidationError('Editor indisponível nesta sessão.');
    const doc = await channel.editText(remote(path));
    this.own(owner, id);
    return { server: session.title, readOnly:channel.readOnly===true, document: { ...doc, save: async (value: string) => {
      this.own(owner, id);
      if (channel.readOnly) throw new ValidationError('Armazenamento aberto em somente leitura.');
      await doc.save(value);
      this.invalidatePreparedDrags(id);
    } } };
  }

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
    for (const [key] of this.preparedDrags) if (key.startsWith(`${id as string}\0`)) this.preparedDrags.delete(key);
    session.channel.close();
  }
  closeOwner(owner: SenderLike): void {
    for (const [id, session] of this.sessions) if (session.owner === owner) this.close(owner, id);
  }
  closeAll(): void {
    for (const [id, session] of this.sessions) { this.sessions.delete(id); session.channel.close(); }
    this.preparedDrags.clear();
    for (const [directory, timer] of this.temporaryDirectories) {
      clearTimeout(timer);
      void rm(directory, { recursive: true, force: true });
      this.temporaryDirectories.delete(directory);
    }
  }
}
