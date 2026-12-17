import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UnsupportedOperationError } from '@ivm/core';
import { SimulatedProvider } from '@ivm/provider-mock';
import { openDatabase, type Db } from '@ivm/database';
import { InMemoryVault, createLogger } from '@ivm/security';
import { IvmService } from './index';

const SECRET = 'S3nh@-Ultra-Secreta-123';
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function setup(extra: Partial<ConstructorParameters<typeof IvmService>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ivm-svc-')); dirs.push(dir);
  const db: Db = openDatabase(join(dir, 'ivm.sqlite'));
  const vault = new InMemoryVault();
  const logs: string[] = [];
  let n = 0;
  const service = new IvmService({
    db, vault, logger: createLogger((l) => logs.push(l)), providerFactory: (c) => new SimulatedProvider(c), newId: () => `id-${++n}`,
    now: () => new Date('2026-03-01T12:00:00.000Z'), ...extra,
  });
  return { dir, db, vault, logs, service };
}
const esxi = { name: 'ESXi Lab', platform: 'esxi', host: 'esxi-lab.local', port: 443, username: 'root', secret: SECRET };

describe('conexões', () => {
  it('cria com somente-leitura por padrão e nunca devolve o segredo', async () => {
    const { service } = setup();
    const dto = await service.createConnection(esxi);
    expect(dto).toMatchObject({ readOnly: true, hasSecret: true, tlsStatus: 'pending', status: 'disconnected', platform: 'esxi' });
    expect(JSON.stringify(dto)).not.toContain(SECRET);
    expect(JSON.stringify(service.listConnections())).not.toContain(SECRET);
  });

  it('o segredo vai SOMENTE ao cofre: não aparece no banco (incl. WAL), na auditoria nem nos logs', async () => {
    const { service, vault, db, dir, logs } = setup();
    const dto = await service.createConnection(esxi);
    await service.updateConnection({ id: dto.id, secret: `${SECRET}-novo` });
    await service.testConnection(dto.id);
    expect(await vault.get(`conn-${dto.id}`)).toBe(`${SECRET}-novo`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    for (const f of readdirSync(dir)) {
      expect(readFileSync(join(dir, f)).includes(Buffer.from(SECRET))).toBe(false);
    }
    expect(JSON.stringify(service.listAudit())).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('valida entrada e destino', async () => {
    const { service } = setup();
    await expect(service.createConnection({ ...esxi, host: 'https://evil/x' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.createConnection({ ...esxi, host: '169.254.169.254' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.createConnection({ ...esxi, platform: 'hyperv' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.createConnection({ ...esxi, name: '   ' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.createConnection(null)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(service.listConnections()).toHaveLength(0);
  });

  it('usa a porta padrão da plataforma quando omitida', async () => {
    const { service } = setup();
    const dto = await service.createConnection({ name: 'PVE', platform: 'proxmox', host: 'pve.local' });
    expect(dto.port).toBe(8006);
    expect(dto.hasSecret).toBe(false);
  });

  it('rejeita duplicata e não deixa segredo órfão no cofre', async () => {
    const { service, vault } = setup();
    await service.createConnection(esxi);
    await expect(service.createConnection(esxi)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await vault.has('conn-id-4')).toBe(false);
  });

  it('atualiza e exige reconfirmar certificado ao mudar o destino', async () => {
    const { service } = setup();
    const dto = await service.createConnection(esxi);
    const upd = await service.updateConnection({ id: dto.id, host: 'outro.local', readOnly: false, name: 'Novo' });
    expect(upd).toMatchObject({ host: 'outro.local', readOnly: false, name: 'Novo', tlsStatus: 'pending' });
    await expect(service.updateConnection({ id: dto.id, port: 99999 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.updateConnection({ id: 'nao-existe', name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('remove conexão e o segredo associado', async () => {
    const { service, vault } = setup();
    const dto = await service.createConnection(esxi);
    await service.deleteConnection(dto.id);
    expect(service.listConnections()).toHaveLength(0);
    expect(await vault.has(`conn-${dto.id}`)).toBe(false);
    await expect(service.deleteConnection(dto.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('registra auditoria de criação/atualização/remoção sem segredos', async () => {
    const { service } = setup();
    const dto = await service.createConnection(esxi);
    await service.updateConnection({ id: dto.id, enabled: false });
    await service.deleteConnection(dto.id);
    expect(service.listAudit().map((a) => a.action).reverse()).toEqual(['connection.create', 'connection.update', 'connection.delete']);
  });
});

describe('teste de conexão, inventário e dashboard (dados simulados)', () => {
  it('teste é identificado como simulado e marca versão não testada', async () => {
    const { service } = setup();
    const dto = await service.createConnection(esxi);
    const res = await service.testConnection(dto.id);
    expect(res).toMatchObject({ ok: true, simulated: true, status: 'version_untested' });
    expect(service.listConnections()[0]?.status).toBe('version_untested');
  });

  it('inventário agrupa conexão → host → VM e declara capacidades honestas', async () => {
    const { service } = setup();
    await service.createConnection(esxi);
    await service.createConnection({ name: 'PVE', platform: 'proxmox', host: 'pve.local' });
    const inv = await service.getInventory();
    expect(inv.simulated).toBe(true);
    const pve = inv.connections.find((c) => c.connection.platform === 'proxmox')!;
    expect(pve.hosts[0]?.vms.map((v) => v.kind).sort()).toEqual(['container-lxc', 'vm-qemu', 'vm-qemu']);
    expect(pve.capabilities?.inventory).toEqual({ status: 'supported' });
    expect(pve.capabilities?.powerOn).toEqual({ status: 'not_implemented' });
    expect(pve.capabilities?.console).toEqual({ status: 'not_implemented' });
  });

  it('dashboard vazio sem conexões; com conexões soma estados', async () => {
    const { service } = setup();
    expect((await service.getDashboard()).vmCounts.total).toBe(0);
    await service.createConnection(esxi);
    const d = await service.getDashboard();
    expect(d.vmCounts).toEqual({ on: 2, off: 1, suspended: 0, unknown: 0, total: 3 });
    expect(d.metrics.every((m) => m.source === 'simulado' && m.estimated === false)).toBe(true);
  });

  it('falha de um provedor não derruba o inventário das demais conexões', async () => {
    const { service } = setup({
      providerFactory: (c) => {
        if (c.platform === 'esxi') throw new UnsupportedOperationError('API incompatível');
        return new SimulatedProvider(c);
      },
    });
    await service.createConnection(esxi);
    await service.createConnection({ name: 'PVE', platform: 'proxmox', host: 'pve.local' });
    const inv = await service.getInventory();
    expect(inv.connections.find((c) => c.connection.platform === 'esxi')?.error).toBe('API incompatível');
    expect(inv.connections.find((c) => c.connection.platform === 'proxmox')?.hosts).toHaveLength(1);
  });

  it('conexão desativada não é consultada', async () => {
    const { service } = setup();
    const dto = await service.createConnection(esxi);
    await service.updateConnection({ id: dto.id, enabled: false });
    expect((await service.getInventory()).connections[0]?.hosts).toEqual([]);
  });

  it('o provedor simulado não finge operações: energia/snapshot lançam não-implementado', async () => {
    const p = new SimulatedProvider({ id: 'c', platform: 'esxi' });
    await expect(p.executePowerAction('c:vm-101', 'power_on')).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(p.createSnapshot()).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect(await p.openConsole('c:vm-101')).toMatchObject({ kind: 'unsupported' });
  });
});
