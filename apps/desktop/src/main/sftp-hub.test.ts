import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '@ivm/security';
import type { SftpChannel } from '@ivm/ssh';
import type { SenderLike } from './console-hub';
import { SftpHub } from './sftp-hub';

const tempDirs: string[] = [];
afterEach(() => { while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true }); });

function setup(channelOverrides: Partial<SftpChannel> = {}) {
  const uploaded: string[] = [];
  const downloaded: Array<[string, string]> = [];
  const channel: SftpChannel = {
    home: '/home/admin',
    list: async () => [], mkdir: async () => undefined, rename: async () => undefined,
    remove: async () => undefined, exists: async (path) => path.endsWith('/already.txt'),
    upload: async (_local, remote) => { uploaded.push(remote); },
    download: async (remote, local) => { downloaded.push([remote, local]); },
    close: () => undefined,
    ...channelOverrides,
  };
  const logger = createLogger(() => undefined);
  const service = { prepareSftp: async () => ({ host: 'server.example', port: 22, username: 'admin', pin: 'SHA256:test', title: 'admin@server.example', password: 'secret' }) };
  const hub = new SftpHub(service, logger, async () => channel);
  const owner: SenderLike = { send: () => undefined };
  return { hub, owner, uploaded, downloaded };
}

describe('SftpHub', () => {
  it('valida todos os conflitos de upload antes de iniciar o primeiro arquivo', async () => {
    const localDir = mkdtempSync(join(tmpdir(), 'ivm-sftp-local-')); tempDirs.push(localDir);
    const first = join(localDir, 'first.txt'); const existing = join(localDir, 'already.txt');
    writeFileSync(first, 'first'); writeFileSync(existing, 'existing');
    const { hub, owner, uploaded } = setup();
    const session = await hub.openSession(owner, { profileId: 'p1' });
    await expect(hub.upload(owner, session.id, '/home/admin', [first, existing]))
      .rejects.toThrow(/Já existem no servidor: already\.txt/);
    expect(uploaded).toEqual([]);
    hub.close(owner, session.id);
  });

  it('baixa vários arquivos para uma pasta escolhida sem sobrescrever silenciosamente', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ivm-sftp-')); tempDirs.push(dir);
    const { hub, owner, downloaded } = setup({ exists: async () => false });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const result = await hub.downloadMany(owner, session.id, ['/home/admin/one.txt', '/home/admin/two.log'], dir);
    expect(result).toMatchObject({ count: 2, files: ['one.txt', 'two.log'] });
    expect(downloaded.map((x) => x[0])).toEqual(['/home/admin/one.txt', '/home/admin/two.log']);
    expect(downloaded[0]?.[1]).toBe(join(dir, 'one.txt'));
    hub.close(owner, session.id);
  });

  it('move arquivos remotos para uma subpasta sem baixar e reenviar', async () => {
    const renamed: Array<[string, string]> = [];
    const { hub, owner } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'report.txt', path: '/home/admin/report.txt', kind: 'file', size: 20, modifiedAt: null, permissions: '644' }]
        : path === '/home/admin/archive' ? [] : [],
      exists: async () => false,
      rename: async (source, target) => { renamed.push([source, target]); },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const result = await hub.move(owner, session.id, ['/home/admin/report.txt'], '/home/admin/archive');
    expect(result).toEqual({ files: ['report.txt'], count: 1 });
    expect(renamed).toEqual([['/home/admin/report.txt', '/home/admin/archive/report.txt']]);
    hub.close(owner, session.id);
  });

  it('não move arquivos quando já existe um nome igual na pasta de destino', async () => {
    const renamed: Array<[string, string]> = [];
    const { hub, owner } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'report.txt', path: '/home/admin/report.txt', kind: 'file', size: 20, modifiedAt: null, permissions: '644' }]
        : path === '/home/admin/archive' ? [] : [],
      exists: async (path) => path === '/home/admin/archive/report.txt',
      rename: async (source, target) => { renamed.push([source, target]); },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    await expect(hub.move(owner, session.id, ['/home/admin/report.txt'], '/home/admin/archive'))
      .rejects.toThrow(/Já existem no destino: report\.txt/);
    expect(renamed).toEqual([]);
    hub.close(owner, session.id);
  });

  it('move uma pasta remota inteira para outra pasta sem baixar e reenviar seu conteúdo', async () => {
    const renamed: Array<[string, string]> = [];
    const { hub, owner } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'project', path: '/home/admin/project', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' }]
        : path === '/home/admin/archive' ? [] : [],
      exists: async () => false,
      rename: async (source, target) => { renamed.push([source, target]); },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const result = await hub.move(owner, session.id, ['/home/admin/project'], '/home/admin/archive');
    expect(result).toEqual({ files: ['project'], count: 1 });
    expect(renamed).toEqual([['/home/admin/project', '/home/admin/archive/project']]);
    hub.close(owner, session.id);
  });

  it('não permite mover uma pasta para dentro dela mesma ou de uma subpasta', async () => {
    const renamed: Array<[string, string]> = [];
    const { hub, owner } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'project', path: '/home/admin/project', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' }]
        : [],
      exists: async () => false,
      rename: async (source, target) => { renamed.push([source, target]); },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    await expect(hub.move(owner, session.id, ['/home/admin/project'], '/home/admin/project/archive'))
      .rejects.toThrow(/dentro dela mesma/);
    expect(renamed).toEqual([]);
    hub.close(owner, session.id);
  });

  it('prepara uma cópia temporária do arquivo remoto para abrir no aplicativo associado', async () => {
    const { hub, owner, downloaded } = setup({ download: async (remote, local) => { downloaded.push([remote, local]); writeFileSync(local, 'conteúdo remoto'); } });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const result = await hub.prepareFileOpen(owner, session.id, '/home/admin/config.txt');
    tempDirs.push(dirname(result.localPath));
    expect(result.fileName).toBe('config.txt');
    expect(downloaded[0]?.[0]).toBe('/home/admin/config.txt');
    expect(readFileSync(result.localPath, 'utf8')).toBe('conteúdo remoto');
    hub.close(owner, session.id);
  });

  it('prepara arquivos remotos para arrastar ao sistema operacional e valida que são arquivos', async () => {
    const { hub, owner, downloaded } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'backup.zip', path: '/home/admin/backup.zip', kind: 'file', size: 1200, modifiedAt: null, permissions: '644' }]
        : [],
      download: async (remote, local) => { downloaded.push([remote, local]); writeFileSync(local, 'arquivo remoto'); },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const files = await hub.prepareFilesForDrag(owner, session.id, ['/home/admin/backup.zip']);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('ideal-vm-sftp-drag-');
    expect(readFileSync(files[0]!, 'utf8')).toBe('arquivo remoto');
    expect(downloaded[0]?.[0]).toBe('/home/admin/backup.zip');
    expect(hub.getPreparedFilesForDrag(owner, session.id, ['/home/admin/backup.zip'])).toEqual(files);
    expect(hub.getPreparedFilesForDrag(owner, session.id, ['/home/admin/not-prepared.zip'])).toBeNull();
    await hub.mkdir(owner, session.id, '/home/admin', 'nova-pasta');
    expect(hub.getPreparedFilesForDrag(owner, session.id, ['/home/admin/backup.zip'])).toBeNull();
    await expect(hub.prepareFilesForDrag(owner, session.id, ['/home/admin/not-a-file'])).rejects.toThrow(/não é um arquivo ou pasta disponível/);
    hub.closeAll();
  });

  it('prepara uma pasta remota completa para arrastar ao computador, mantendo subpastas e pastas vazias', async () => {
    const listing: Record<string, Array<{ name: string; path: string; kind: 'file' | 'directory'; size: number; modifiedAt: null; permissions: string }>> = {
      '/home/admin': [
        { name: 'project', path: '/home/admin/project', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' },
      ],
      '/home/admin/project': [
        { name: 'readme.txt', path: '/home/admin/project/readme.txt', kind: 'file', size: 12, modifiedAt: null, permissions: '644' },
        { name: 'assets', path: '/home/admin/project/assets', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' },
        { name: 'empty', path: '/home/admin/project/empty', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' },
      ],
      '/home/admin/project/assets': [
        { name: 'logo.svg', path: '/home/admin/project/assets/logo.svg', kind: 'file', size: 20, modifiedAt: null, permissions: '644' },
      ],
      '/home/admin/project/empty': [],
    };
    const { hub, owner, downloaded } = setup({
      list: async (path) => listing[path] ?? [],
      download: async (remote, local) => {
        downloaded.push([remote, local]);
        mkdirSync(dirname(local), { recursive: true });
        writeFileSync(local, `conteúdo de ${remote}`);
      },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const draggedPaths = await hub.prepareFilesForDrag(owner, session.id, ['/home/admin/project']);
    const projectPath = draggedPaths[0]!;
    tempDirs.push(dirname(projectPath));

    expect(draggedPaths).toHaveLength(1);
    expect(statSync(projectPath).isDirectory()).toBe(true);
    expect(readFileSync(join(projectPath, 'readme.txt'), 'utf8')).toBe('conteúdo de /home/admin/project/readme.txt');
    expect(readFileSync(join(projectPath, 'assets', 'logo.svg'), 'utf8')).toBe('conteúdo de /home/admin/project/assets/logo.svg');
    expect(existsSync(join(projectPath, 'empty'))).toBe(true);
    expect(downloaded.map(([remote]) => remote)).toEqual([
      '/home/admin/project/readme.txt', '/home/admin/project/assets/logo.svg',
    ]);
    hub.close(owner, session.id);
  });

  it('interrompe exportação recursiva quando a pasta contém link simbólico', async () => {
    const { hub, owner } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'project', path: '/home/admin/project', kind: 'directory', size: 0, modifiedAt: null, permissions: '755' }]
        : path === '/home/admin/project'
          ? [{ name: 'outside', path: '/home/admin/project/outside', kind: 'symlink', size: 0, modifiedAt: null, permissions: '777' }]
          : [],
      exists: async () => false,
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    await expect(hub.prepareFilesForDrag(owner, session.id, ['/home/admin/project']))
      .rejects.toThrow(/link simbólico/);
    hub.closeAll();
  });

  it('gera miniatura de imagem sem expor o caminho temporário local', async () => {
    const { hub, owner, downloaded } = setup({
      list: async (path) => path === '/home/admin'
        ? [{ name: 'photo.png', path: '/home/admin/photo.png', kind: 'file', size: 12, modifiedAt: null, permissions: '644' }]
        : [],
      download: async (remote, local) => {
        downloaded.push([remote, local]);
        writeFileSync(local, 'conteudo-png');
      },
    });
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const preview = await hub.previewImage(owner, session.id, '/home/admin/photo.png');
    expect(preview.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(preview.dataUrl).not.toContain(downloaded[0]?.[1]);
    hub.close(owner, session.id);
  });

  it('não permite que outro renderer utilize a sessão SFTP', async () => {
    const { hub, owner } = setup();
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const other: SenderLike = { send: vi.fn() };
    await expect(hub.list(other, session.id, '/')).rejects.toThrow(/Sessão SFTP inválida/);
    hub.close(owner, session.id);
  });
});

it('protege sessões de armazenamento somente leitura no processo principal',async()=>{
  const mkdir=vi.fn(async()=>undefined), save=vi.fn(async()=>undefined);
  const {hub,owner}=setup({readOnly:true,mkdir,editText:async()=>({text:'original',eol:'LF',bom:false,save})});
  const session=await hub.openSession(owner,{profileId:'p1'});
  expect(session.readOnly).toBe(true);
  await expect(hub.mkdir(owner,session.id,'/','test')).rejects.toThrow(/somente leitura/);
  await expect(hub.rename(owner,session.id,'/a','b')).rejects.toThrow(/somente leitura/);
  await expect(hub.remove(owner,session.id,'/a','file')).rejects.toThrow(/somente leitura/);
  await expect(hub.upload(owner,session.id,'/',[])).rejects.toThrow(/somente leitura/);
  await expect(hub.move(owner,session.id,['/a'],'/b')).rejects.toThrow(/somente leitura/);
  const doc=await hub.editDocument(owner,session.id,'/a');
  expect(doc.readOnly).toBe(true);
  await expect(doc.document.save('novo')).rejects.toThrow(/somente leitura/);
  expect(mkdir).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();
  hub.close(owner,session.id);
});

it('encerra somente sessões do dono da janela e rejeita sessão cujo renderer foi destruído', async()=>{
  const close=vi.fn();
  const {hub,owner}=setup({close});
  const other:SenderLike={send:()=>undefined};
  const a=await hub.openSession(owner,{profileId:'p1'});
  const b=await hub.openSession(other,{profileId:'p1'});
  hub.closeOwner(owner);
  expect(close).toHaveBeenCalledTimes(1);
  await expect(hub.list(owner,a.id,'/home/admin')).rejects.toThrow(/Sessão SFTP inválida/);
  await expect(hub.list(other,b.id,'/home/admin')).resolves.toEqual([]);
  await expect(hub.openSession({send:()=>undefined,isDestroyed:()=>true},{profileId:'p1'})).rejects.toThrow(/Sessão encerrada/);
  expect(close).toHaveBeenCalledTimes(2);
  hub.closeAll();
});
