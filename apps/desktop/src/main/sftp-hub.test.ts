import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    await expect(hub.prepareFilesForDrag(owner, session.id, ['/home/admin/not-a-file'])).rejects.toThrow(/não é um arquivo disponível/);
    hub.closeAll();
  });

  it('não permite que outro renderer utilize a sessão SFTP', async () => {
    const { hub, owner } = setup();
    const session = await hub.openSession(owner, { profileId: 'p1' });
    const other: SenderLike = { send: vi.fn() };
    await expect(hub.list(other, session.id, '/')).rejects.toThrow(/Sessão SFTP inválida/);
    hub.close(owner, session.id);
  });
});
