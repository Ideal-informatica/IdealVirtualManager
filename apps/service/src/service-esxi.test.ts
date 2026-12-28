import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EsxiProvider } from '@ivm/provider-esxi';
import { startFakeEsxi, type FakeEsxi } from '@ivm/provider-esxi/testing';
import { openDatabase } from '@ivm/database';
import { InMemoryVault, createLogger } from '@ivm/security';
import { IvmService } from './index';

let fake: FakeEsxi;
beforeAll(async () => { fake = await startFakeEsxi(); });
afterAll(async () => { await fake.close(); });
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ivm-esxi-')); dirs.push(dir);
  const logs: string[] = [];
  const logger = createLogger((l) => logs.push(l));
  const service = new IvmService({
    db: openDatabase(join(dir, 'ivm.sqlite')), vault: new InMemoryVault(), logger,
    providerFactory: (c, secret) => new EsxiProvider({ connection: c, secret: secret ?? '', logger, pollIntervalMs: 5, taskTimeoutMs: 3000, requestTimeoutMs: 2000 }),
  });
  return { service, logs };
}
const create = (service: IvmService, over: Record<string, unknown> = {}) =>
  service.createConnection({ name: 'ESXi Lab', platform: 'esxi', host: fake.host, port: fake.port, username: fake.user, secret: fake.password, ...over });
async function trusted(service: IvmService, over: Record<string, unknown> = {}) {
  const c = await create(service, over);
  const probe = await service.probeCertificate(c.id);
  return service.trustCertificate({ id: c.id, fingerprintSha256: probe.fingerprintSha256 });
}
beforeEach(() => {
  fake.stats.methods.length = 0; fake.stats.mutations.length = 0; fake.failTasks = false;
  fake.vms.get('1')!.power = 'poweredOn'; fake.vms.get('3')!.power = 'poweredOff'; for (const v of fake.vms.values()) v.snaps = [];
});

describe('ESXi pelo serviço (certificado → teste → inventário)', () => {
  it('exige usuário para ESXi', async () => {
    const { service } = setup();
    await expect(service.createConnection({ name: 'x', platform: 'esxi', host: fake.host, port: fake.port })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('sem certificado confirmado: não conecta e não envia credenciais', async () => {
    const { service } = setup();
    const c = await create(service);
    await expect(service.testConnection(c.id)).rejects.toMatchObject({ code: 'TLS_TRUST' });
    expect(service.listConnections()[0]?.status).toBe('certificate_pending');
    const inv = await service.getInventory();
    expect(inv.connections[0]?.error).toMatch(/Certificado/);
    expect(fake.stats.methods).toEqual([]);
  });

  it('fluxo completo: verificar, confiar, testar, inventariar e ver métricas reais', async () => {
    const { service } = setup();
    const c = await create(service);
    const probe = await service.probeCertificate(c.id);
    expect(probe).toMatchObject({ trust: 'pending', fingerprintSha256: fake.fingerprint, selfSigned: true, previousFingerprintSha256: null });
    expect((await service.trustCertificate({ id: c.id, fingerprintSha256: probe.fingerprintSha256 })).tlsStatus).toBe('trusted');
    expect((await service.probeCertificate(c.id)).trust).toBe('trusted');

    const t = await service.testConnection(c.id);
    expect(t).toMatchObject({ ok: true, simulated: false, status: 'connected' });
    const inv = await service.getInventory();
    expect(inv.simulated).toBe(false);
    expect(inv.connections[0]?.hosts[0]?.vms.map((v) => v.name).sort()).toEqual(['lab-arquivos', 'lab-dc01', 'lab-teste']);
    const dash = await service.getDashboard();
    expect(dash.vmCounts).toMatchObject({ on: 2, off: 1, total: 3 });
    expect(dash.metrics.find((m) => m.name === 'cpu')).toMatchObject({ used: 3600, total: 19200, source: 'esxi:quickStats' });
  });

  it('remoção exige confirmação, VM correta, RW e confirmação adicional para destruir',async()=>{
    const {service}=setup();
    const c=await trusted(service,{readOnly:false});
    const ref={connectionId:c.id,vmId:c.id+':3'};
    await expect(service.removeVm({...ref,mode:'unregister',confirmed:false})).rejects.toMatchObject({code:'VALIDATION'});
    await expect(service.removeVm({...ref,mode:'destroy',confirmed:true})).rejects.toMatchObject({code:'VALIDATION'});
    await expect(service.removeVm({...ref,vmId:'other:3',mode:'unregister',confirmed:true})).rejects.toMatchObject({code:'VALIDATION'});
    expect(fake.stats.mutations).toEqual([]);
    expect(await service.removeVm({...ref,mode:'unregister',confirmed:true})).toMatchObject({state:'succeeded'});
    expect(await service.removeVm({...ref,mode:'destroy',confirmed:true,acknowledgeDiskDeletion:true})).toMatchObject({state:'succeeded'});
    expect(fake.stats.mutations).toEqual(['UnregisterVM','Destroy_Task']);
    await service.dispose();
  });

  it('confirmar fingerprint errada é recusado e nada é gravado', async () => {
    const { service } = setup();
    const c = await create(service);
    await expect(service.trustCertificate({ id: c.id, fingerprintSha256: 'AA:'.repeat(31) + 'AA' })).rejects.toMatchObject({ code: 'TLS_TRUST' });
    expect(service.listConnections()[0]?.tlsStatus).toBe('pending');
  });

  it('senha errada: erro de autenticação e status de erro; senha fora dos logs', async () => {
    const { service, logs } = setup();
    const c = await trusted(service, { secret: 'senha-errada-ABC' });
    await expect(service.testConnection(c.id)).rejects.toMatchObject({ code: 'AUTHENTICATION' });
    expect(service.listConnections()[0]?.status).toBe('error');
    expect(logs.join('\n')).not.toContain('senha-errada-ABC');
  });

  it('mudar host/porta zera a confiança do certificado', async () => {
    const { service } = setup();
    const c = await trusted(service);
    expect((await service.updateConnection({ id: c.id, port: fake.port + 1 })).tlsStatus).toBe('pending');
  });
});

describe('operações (somente leitura por padrão, confirmações, auditoria)', () => {
  async function ready(readOnly = false) {
    const ctx = setup();
    const c = await trusted(ctx.service, { readOnly });
    const inv = await ctx.service.getInventory();
    const vm = (name: string) => inv.connections[0]!.hosts[0]!.vms.find((v) => v.name === name)!.id;
    return { ...ctx, c, vm };
  }

  it('conexão somente leitura bloqueia energia e snapshots sem tocar o ESXi', async () => {
    const { service, c, vm } = await ready(true);
    await expect(service.powerAction({ connectionId: c.id, vmId: vm('lab-teste'), action: 'power_on' })).rejects.toMatchObject({ code: 'PERMISSION' });
    await expect(service.createSnapshot({ connectionId: c.id, vmId: vm('lab-teste'), name: 'x' })).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(fake.stats.mutations).toEqual([]);
    expect((await service.getInventory()).connections[0]?.capabilities?.powerOn.status).toBe('permission_required');
  });

  it('ligar sem confirmação; desligar/forçar exigem confirmação explícita', async () => {
    const { service, c, vm } = await ready();
    expect((await service.powerAction({ connectionId: c.id, vmId: vm('lab-teste'), action: 'power_on' })).state).toBe('succeeded');
    expect(fake.vms.get('3')!.power).toBe('poweredOn');
    await expect(service.powerAction({ connectionId: c.id, vmId: vm('lab-dc01'), action: 'power_off_forced' })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('confirmação') });
    expect(fake.vms.get('1')!.power).toBe('poweredOn');
    await service.powerAction({ connectionId: c.id, vmId: vm('lab-dc01'), action: 'power_off_forced', confirmed: true });
    expect(fake.vms.get('1')!.power).toBe('poweredOff');
  });

  it('estado inválido vira erro claro e é auditado como falha', async () => {
    const { service, c, vm } = await ready();
    await expect(service.powerAction({ connectionId: c.id, vmId: vm('lab-dc01'), action: 'power_on' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const a = service.listAudit()[0]!;
    expect(a).toMatchObject({ action: 'vm.power', result: 'failure' });
  });

  it('VM de outra conexão é rejeitada', async () => {
    const { service, c } = await ready();
    await expect(service.powerAction({ connectionId: c.id, vmId: 'outra-conexao:1', action: 'power_on' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('falha da tarefa no ESXi é reportada como erro (não como sucesso)', async () => {
    const { service, c, vm } = await ready();
    fake.failTasks = true;
    await expect(service.powerAction({ connectionId: c.id, vmId: vm('lab-teste'), action: 'power_on' })).rejects.toMatchObject({ message: expect.stringContaining('Falha simulada') });
    expect(service.listAudit()[0]).toMatchObject({ action: 'vm.power', result: 'failure' });
  });

  it('snapshots: criar, listar, reverter e excluir (os dois últimos com confirmação)', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-arquivos') };
    await service.createSnapshot({ ...ref, name: 'antes da atualização', description: 'teste' });
    const [s] = await service.listSnapshots(ref);
    expect(s).toMatchObject({ name: 'antes da atualização', parentId: null });
    await expect(service.revertSnapshot({ ...ref, snapshotId: s!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.deleteSnapshot({ ...ref, snapshotId: s!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await service.revertSnapshot({ ...ref, snapshotId: s!.id, confirmed: true })).state).toBe('succeeded');
    expect((await service.deleteSnapshot({ ...ref, snapshotId: s!.id, confirmed: true })).state).toBe('succeeded');
    expect(await service.listSnapshots(ref)).toEqual([]);
  });

  it('auditoria registra as operações sem segredos e dispose faz logout', async () => {
    const { service, c, vm } = await ready();
    await service.powerAction({ connectionId: c.id, vmId: vm('lab-teste'), action: 'power_on' });
    const rec = service.listAudit().find((a) => a.action === 'vm.power')!;
    expect(rec).toMatchObject({ result: 'success', actor: 'local-admin', details: { action: 'power_on' } });
    expect(JSON.stringify(service.listAudit())).not.toContain(fake.password);
    await service.dispose();
    expect(fake.stats.methods.at(-1)).toBe('Logout');
  });
});

describe('detalhes e edição de VM pelo serviço', () => {
  async function ready(readOnly = false) {
    const ctx = setup();
    const c = await trusted(ctx.service, { readOnly });
    const inv = await ctx.service.getInventory();
    const vm = (name: string) => inv.connections[0]!.hosts[0]!.vms.find((v) => v.name === name)!.id;
    return { ...ctx, c, vm };
  }
  beforeEach(() => { const v = fake.vms.get('3')!; v.name = 'lab-teste'; v.numCpu = 1; v.memoryMB = 2048; v.annotation = ''; });

  it('devolve os detalhes da VM selecionada', async () => {
    const { service, c, vm } = await ready();
    const d = await service.getVmDetails({ connectionId: c.id, vmId: vm('lab-dc01') });
    expect(d).toMatchObject({ name: 'lab-dc01', numCpu: 2, memoryMiB: 4096 });
    expect(d.disks).toHaveLength(1);
  });
  it('edição exige confirmação, valida e é auditada sem o texto das anotações', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-teste') };
    await expect(service.editVm({ ...ref, numCpu: 2 })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('confirmação') });
    await expect(service.editVm({ ...ref, numCpu: 0, confirmed: true })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.editVm({ ...ref, confirmed: true })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(fake.stats.mutations).toEqual([]);
    const r = await service.editVm({ ...ref, numCpu: 2, memoryMiB: 3072, annotation: 'segredo-interno-123', confirmed: true });
    expect(r.state).toBe('succeeded');
    expect(fake.vms.get('3')).toMatchObject({ numCpu: 2, memoryMB: 3072, annotation: 'segredo-interno-123' });
    const a = service.listAudit()[0]!;
    expect(a).toMatchObject({ action: 'vm.edit', result: 'success', details: { fields: ['annotation', 'numCpu', 'memoryMiB'] } });
    expect(JSON.stringify(a)).not.toContain('segredo-interno-123');
  });
  it('somente leitura bloqueia a edição sem tocar o ESXi', async () => {
    const { service, c, vm } = await ready(true);
    await expect(service.editVm({ connectionId: c.id, vmId: vm('lab-teste'), name: 'x', confirmed: true })).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(fake.stats.mutations).toEqual([]);
  });
  it('recusa do ESXi (VM ligada, CPU) vira erro claro e falha auditada', async () => {
    const { service, c, vm } = await ready();
    await expect(service.editVm({ connectionId: c.id, vmId: vm('lab-dc01'), numCpu: 8, confirmed: true })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(service.listAudit()[0]).toMatchObject({ action: 'vm.edit', result: 'failure' });
  });
});

describe('opções do servidor e edição ampliada pelo serviço', () => {
  async function ready() {
    const ctx = setup();
    const c = await trusted(ctx.service, { readOnly: false });
    const inv = await ctx.service.getInventory();
    const vm = (name: string) => inv.connections[0]!.hosts[0]!.vms.find((v) => v.name === name)!.id;
    return { ...ctx, c, vm };
  }
  beforeEach(() => { Object.assign(fake.vms.get('3')!, { name: 'lab-teste', numCpu: 1, memoryMB: 2048, guestId: 'windows2019srv_64Guest', coresPerSocket: 1, cpuHotAdd: false, memHotAdd: false, power: 'poweredOff' }); });

  it('entrega as opções lidas do ESXi', async () => {
    const { service, c, vm } = await ready();
    const o = await service.getVmEditOptions({ connectionId: c.id, vmId: vm('lab-teste') });
    expect(o).toMatchObject({ fromServer: true, cpu: { maxCoresPerSocket: 16 }, memory: { recommendedMiB: 2048 } });
    expect(o.guestOsList.length).toBe(4);
  });
  it('aplica a edição completa (SO, soquetes×núcleos, hot-add, recursos) após confirmação', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-teste') };
    const change = { guestId: 'ubuntu64Guest', numCpu: 8, coresPerSocket: 4, memoryMiB: 8192, cpuHotAddEnabled: true, memoryAllocation: { reservation: 0, limit: -1, sharesLevel: 'normal', shares: 81920 } };
    await expect(service.editVm({ ...ref, ...change })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('confirmação') });
    expect((await service.editVm({ ...ref, ...change, confirmed: true })).state).toBe('succeeded');
    expect(fake.vms.get('3')).toMatchObject({ guestId: 'ubuntu64Guest', numCpu: 8, coresPerSocket: 4, memoryMB: 8192, cpuHotAdd: true });
  });
  it('rejeita combinações inválidas antes de falar com o ESXi', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-teste'), confirmed: true };
    await expect(service.editVm({ ...ref, numCpu: 4, coresPerSocket: 3 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.editVm({ ...ref, cpuAllocation: { reservation: 9, limit: 1, sharesLevel: 'normal', shares: 1 } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.editVm({ ...ref, guestId: 'x y' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(fake.stats.mutations).toEqual([]);
  });
});

describe('dispositivos pelo serviço', () => {
  async function ready(readOnly = false) {
    const ctx = setup();
    const c = await trusted(ctx.service, { readOnly });
    const inv = await ctx.service.getInventory();
    const vm = (name: string) => inv.connections[0]!.hosts[0]!.vms.find((v) => v.name === name)!.id;
    return { ...ctx, c, vm };
  }
  beforeEach(() => { const v = fake.vms.get('3')!; v.name = 'lab-teste'; v.power = 'poweredOff'; v.devices = fake.defaultDevices(v.name, v.id); });

  it('entrega as listas do host (redes, datastores, ISOs)', async () => {
    const { service, c, vm } = await ready();
    const o = await service.getVmDeviceOptions({ connectionId: c.id, vmId: vm('lab-teste') });
    expect(o.networks).toContain('externa'); expect(o.isoFiles.length).toBe(2);
  });
  it('aplica mudanças de dispositivos só após confirmação e as audita (sem conteúdo)', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-teste') };
    const deviceChanges = [{ op: 'add-nic', adapterType: 'E1000e', network: 'externa', startConnected: true }, { op: 'add-disk', sizeGiB: 5, datastore: 'datastore1', provisioning: 'thin' }];
    await expect(service.editVm({ ...ref, deviceChanges })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('confirmação') });
    expect(fake.stats.mutations).toEqual([]);
    expect((await service.editVm({ ...ref, deviceChanges, confirmed: true })).state).toBe('succeeded');
    const d = await service.getVmDetails(ref);
    expect(d.devices.filter((x) => x.kind === 'nic')).toHaveLength(2);
    expect(d.disks).toHaveLength(2);
    expect(service.listAudit()[0]).toMatchObject({ action: 'vm.edit', details: { deviceOps: ['add-nic', 'add-disk'] } });
  });
  it('rejeita formatos inválidos e somente leitura', async () => {
    const { service, c, vm } = await ready();
    const ref = { connectionId: c.id, vmId: vm('lab-teste'), confirmed: true };
    for (const bad of [[], [{ op: 'format-c' }], [{ op: 'remove-device', key: 'x' }], 'nada', [{ op: 'add-nic', adapterType: 'E1000', network: 5, startConnected: true }]]) {
      await expect(service.editVm({ ...ref, deviceChanges: bad })).rejects.toMatchObject({ code: 'VALIDATION' });
    }
    expect(fake.stats.mutations).toEqual([]);
    const ro = await ready(true);
    await expect(ro.service.editVm({ connectionId: ro.c.id, vmId: ro.vm('lab-teste'), deviceChanges: [{ op: 'add-floppy' }], confirmed: true })).rejects.toMatchObject({ code: 'PERMISSION' });
  });
});


it('isola a sessão de implantação NFC das consultas e reconexões do inventário',async()=>{
  const {service}=setup();const c=await trusted(service,{readOnly:false});
  const dir=mkdtempSync(join(tmpdir(),'ivm-ovf-'));dirs.push(dir);
  const path=join(dir,'appliance.ovf');
  const descriptor='<Envelope xmlns:ovf="http://schemas.dmtf.org/ovf/envelope/1"><NetworkSection><Network ovf:name="source-net"/></NetworkSection><VirtualSystem ovf:id="appliance"><Name>Appliance</Name></VirtualSystem></Envelope>';
  writeFileSync(path,descriptor);writeFileSync(join(dir,'disk.vmdk'),'disk');
  await service.getInventory(); // establish ordinary monitoring session
  const before=fake.stats.soapSessions.length,uploads=fake.nfcUploaded.length;
  fake.nfcInitializationSteps=Array<number>(1000).fill(0);
  let started!:()=>void;const initializing=new Promise<void>(r=>{started=r;});
  const deployment=service.esxiDatastore(c.id,'deploy',true,true,p=>p.datastores.deploy({kind:'local',path},
    {name:'Sessão dedicada',datastoreId:c.id+':datastore-1',provisioning:'thin',networks:[{source:'source-net',networkId:c.id+':network-1'}]},
    event=>{if(event.initializationProgress!==undefined)started();}));
  try{
    await Promise.race([initializing,deployment]);
    await service.esxiDatastore(c.id,'serverTasks',false,false,p=>p.datastores.recentTasks());
    await service.testConnection(c.id); // logs out the normal session and logs in again
    fake.nfcInitializationSteps=[]; // allow the fake host to become ready
    await expect(deployment).resolves.toMatchObject({message:expect.stringContaining('Máquina importada')});
    const requests=fake.stats.soapSessions.slice(before);
    const owner=requests.find(r=>r.method==='ImportVApp')?.session;
    expect(owner).toBeTruthy();
    expect(requests.filter(r=>r.type==='HttpNfcLease').every(r=>r.session===owner)).toBe(true);
    expect(requests.find(r=>r.type==='TaskManager')?.session).not.toBe(owner);
    expect(requests.find(r=>r.method==='Logout')?.session).not.toBe(owner);
    expect(requests.some(r=>r.method==='Logout'&&r.session===owner)).toBe(true);
    expect(fake.stats.nfcUploadSessions.at(-1)).toBe(owner);
    expect(fake.nfcUploaded).toHaveLength(uploads+1);
    expect(fake.stats.ovfDescriptors.at(-1)).toBe(descriptor);
  }finally{fake.nfcInitializationSteps=[];await deployment.catch(()=>undefined);await service.dispose();}
});
