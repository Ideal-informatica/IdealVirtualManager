import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Connection } from '@ivm/core';
import { createLogger } from '@ivm/security';
import { EsxiProvider, openWebmksChannel } from './index';
import { startFakeEsxi, type FakeEsxi } from './testing/fake-esxi';

let fake: FakeEsxi;
beforeAll(async () => { fake = await startFakeEsxi(); });
afterAll(async () => { await fake.close(); });

const logs: string[] = [];
const conn = (over: Partial<Connection> = {}): Connection => ({
  id: 'c1', name: 'Lab', platform: 'esxi', host: fake.host, port: fake.port, readOnly: false, enabled: true,
  tlsFingerprintSha256: fake.fingerprint, secretRef: 'conn-c1', username: fake.user,
  createdAt: '', updatedAt: '', ...over,
});
const make = (c: Connection = conn(), secret = fake.password) =>
  new EsxiProvider({ connection: c, secret, logger: createLogger((l) => logs.push(l)), pollIntervalMs: 5, taskTimeoutMs: 2000, requestTimeoutMs: 1500 });
beforeEach(() => {
  logs.length = 0; fake.stats.requests = 0; fake.stats.methods.length = 0; fake.stats.mutations.length = 0;
  fake.failTasks = false; fake.hangRequests = false;
  fake.vms.get('1')!.power = 'poweredOn'; fake.vms.get('3')!.power = 'poweredOff'; for (const v of fake.vms.values()) v.snaps = [];
});

describe('conexão e TLS com pin', () => {
  it('conecta com fingerprint confirmada, detecta versão 6.5 e testa conectividade', async () => {
    const p = make(); await p.connect();
    expect(await p.getVersionInfo()).toMatchObject({ apiVersion: '6.5', tested: true });
    expect(await p.testConnectivity()).toMatchObject({ ok: true, simulated: false });
    expect(fake.stats.methods).toContain('Login');
    await p.disconnect();
    expect(fake.stats.methods.at(-1)).toBe('Logout');
  });
  it('fingerprint diferente: recusa ANTES de enviar qualquer byte (nem credenciais)', async () => {
    const p = make(conn({ tlsFingerprintSha256: 'AA:'.repeat(31) + 'AA' }));
    await expect(p.connect()).rejects.toMatchObject({ code: 'TLS_TRUST' });
    expect(fake.stats.requests).toBe(0);
  });
  it('sem fingerprint aceita: recusa sem tocar a rede', async () => {
    await expect(make(conn({ tlsFingerprintSha256: null })).connect()).rejects.toMatchObject({ code: 'TLS_TRUST' });
    expect(fake.stats.requests).toBe(0);
  });
  it('senha errada: AuthenticationError e a senha não vai para os logs', async () => {
    await expect(make(conn(), 'senha-errada-XYZ').connect()).rejects.toMatchObject({ code: 'AUTHENTICATION' });
    expect(logs.join('\n')).not.toContain('senha-errada-XYZ');
  });
  it('sem usuário: erro de autenticação sem rede', async () => {
    await expect(make(conn({ username: null })).connect()).rejects.toMatchObject({ code: 'AUTHENTICATION' });
    expect(fake.stats.requests).toBe(0);
  });
  it('endpoint que não responde: TimeoutError', async () => {
    fake.hangRequests = true;
    await expect(make().connect()).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
  it('porta sem serviço: ProviderUnavailableError', async () => {
    await expect(make(conn({ port: 1 })).connect()).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });
});

describe('inventário', () => {
  it('lista hosts, VMs (sem templates), datastores e redes', async () => {
    const p = make(); await p.connect();
    expect((await p.listHosts())[0]).toMatchObject({ id: 'c1:ha-host', name: 'esxi-lab-01.local' });
    const vms = await p.listVirtualMachines();
    expect(vms.map((v) => v.name).sort()).toEqual(['lab-arquivos', 'lab-dc01', 'lab-teste']);
    expect(vms.find((v) => v.name === 'lab-dc01')).toMatchObject({ id: 'c1:1', hostId: 'c1:ha-host', powerState: 'on', ipAddress: '192.0.2.11', kind: 'vm-vmware' });
    expect(vms.find((v) => v.name === 'lab-dc01')).toMatchObject({usedBytes:2147483648,provisionedBytes:10737418240,dnsName:'lab-dc01.local'});
    expect(vms.find((v) => v.name === 'lab-teste')).toMatchObject({ powerState: 'off', ipAddress: null,usedBytes:2147483648,provisionedBytes:null,dnsName:null,memoryMiB:expect.any(Number) });
    expect((await p.listDatastores())[0]?.name).toBe('datastore1');
    expect((await p.listNetworks())[0]?.name).toBe('VM Network');
  });
  it('métricas vêm do ESXi, com fonte e sem estimativa', async () => {
    const p = make(); await p.connect();
    const m = Object.fromEntries((await p.getMetrics()).map((x) => [x.name, x]));
    expect(m['cpu']).toMatchObject({ used: 3600, total: 19200, unit: 'MHz', estimated: false });
    expect(m['memory']).toMatchObject({ used: 12288, total: 32768, unit: 'MiB' });
    expect(m['storage']).toMatchObject({ used: 300, total: 500, unit: 'GiB' });
    expect(m['cpu']!.source).toMatch(/^esxi:/);
  });
  it('refaz o login uma vez quando a sessão expira', async () => {
    const p = make(); await p.connect();
    fake.expireSessions();
    expect((await p.listVirtualMachines()).length).toBe(3);
    expect(fake.stats.logins).toBeGreaterThanOrEqual(2);
  });
  it('capacidades: console disponível; em somente leitura as escritas exigem permissão', async () => {
    const rw = await make().getCapabilities();
    expect(rw.powerOn).toEqual({ status: 'supported' });
    expect(rw.console.status).toBe('supported');
    const ro = await make(conn({ readOnly: true })).getCapabilities();
    expect(ro.powerOn.status).toBe('permission_required');
    expect(ro.inventory.status).toBe('supported');
  });
});

describe('remover VM pelo ESXi',()=>{
  it('distingue UnregisterVM de Destroy_Task e não realiza operações de arquivos',async()=>{
    const p=make();await p.connect();
    expect(await p.removeVirtualMachine('c1:3','unregister')).toMatchObject({state:'succeeded'});
    expect(fake.stats.mutations).toContain('UnregisterVM');
    expect(fake.stats.mutations).not.toContain('Destroy_Task');
    expect(await p.removeVirtualMachine('c1:3','destroy')).toMatchObject({state:'succeeded'});
    expect(fake.stats.mutations).toContain('Destroy_Task');
    expect(fake.stats.mutations.some(m=>m.includes('DeleteDatastore'))).toBe(false);
    await p.disconnect();
  });
  it('recusa VM ligada, template e conexão somente leitura antes de qualquer mutação',async()=>{
    const p=make();await p.connect();
    await expect(p.removeVirtualMachine('c1:1','destroy')).rejects.toMatchObject({code:'VALIDATION'});
    await expect(p.removeVirtualMachine('c1:4','unregister')).rejects.toMatchObject({code:'VALIDATION'});
    await expect(make(conn({readOnly:true})).removeVirtualMachine('c1:3','destroy')).rejects.toMatchObject({code:'PERMISSION'});
    expect(fake.stats.mutations).toEqual([]);
    await p.disconnect();
  });
});

describe('energia', () => {
  it('liga uma VM e acompanha a tarefa até concluir', async () => {
    const p = make(); await p.connect();
    const t = await p.executePowerAction('c1:3', 'power_on');
    expect(t.state).toBe('succeeded');
    expect(await p.getPowerState('c1:3')).toBe('on');
  });
  it('desliga forçado e suspende', async () => {
    const p = make(); await p.connect();
    expect((await p.executePowerAction('c1:1', 'suspend')).state).toBe('succeeded');
    expect(await p.getPowerState('c1:1')).toBe('suspended');
  });
  it('desligar/reiniciar convidado informa dependência do VMware Tools', async () => {
    const p = make(); await p.connect();
    const t = await p.executePowerAction('c1:1', 'shutdown_guest');
    expect(t.message).toMatch(/VMware Tools/);
    expect(await p.getPowerState('c1:1')).toBe('off');
  });
  it('estado inválido vira ValidationError claro (não sucesso falso)', async () => {
    const p = make(); await p.connect();
    await expect(p.executePowerAction('c1:1', 'power_on')).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('recusou') });
  });
  it('tarefa que falha no ESXi retorna state=failed com a mensagem', async () => {
    const p = make(); await p.connect(); fake.failTasks = true;
    const t = await p.executePowerAction('c1:3', 'power_on');
    expect(t).toMatchObject({ state: 'failed', message: 'Falha simulada no ESXi' });
  });
  it('modo somente leitura bloqueia ANTES de qualquer chamada de escrita', async () => {
    const p = make(conn({ readOnly: true })); await p.connect();
    await expect(p.executePowerAction('c1:3', 'power_on')).rejects.toMatchObject({ code: 'PERMISSION' });
    await expect(p.createSnapshot('c1:3', 'x', '')).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(fake.stats.mutations).toEqual([]);
  });
  it('rejeita identificadores com caracteres perigosos (injeção XML)', async () => {
    const p = make(); await p.connect();
    await expect(p.executePowerAction('c1:1</_this><x>', 'power_on')).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('snapshots', () => {
  it('cria, lista (com hierarquia), reverte e exclui', async () => {
    const p = make(); await p.connect();
    expect(await p.listSnapshots('c1:2')).toEqual([]);
    await p.createSnapshot('c1:2', 'antes & depois', 'primeiro <teste>');
    await p.createSnapshot('c1:2', 'segundo', '');
    const list = await p.listSnapshots('c1:2');
    expect(list.map((s) => [s.name, s.parentId === null])).toEqual([['antes & depois', true], ['segundo', false]]);
    expect(list[0]!.description).toBe('primeiro <teste>');
    expect((await p.revertSnapshot('c1:2', list[0]!.id)).state).toBe('succeeded');
    expect((await p.deleteSnapshot('c1:2', list[0]!.id)).state).toBe('succeeded');
    expect((await p.listSnapshots('c1:2')).map((s) => s.name)).toEqual(['segundo']);
  });
  it('valida o nome do snapshot', async () => {
    const p = make(); await p.connect();
    await expect(p.createSnapshot('c1:2', '   ', '')).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('segurança', () => {
  it('nenhum log contém a senha, o cookie de sessão ou corpo SOAP', async () => {
    const p = make(); await p.connect(); await p.listVirtualMachines(); await p.executePowerAction('c1:3', 'power_on');
    const all = logs.join('\n');
    expect(all).not.toContain(fake.password);
    expect(all).not.toMatch(/vmware_soap_session|<soapenv|<password/);
    expect(all).toContain('vim call');
  });
});

describe('detalhes e edição da VM', () => {
  const reset = () => {
    const v = fake.vms.get('3')!; v.name = 'lab-teste'; v.numCpu = 1; v.memoryMB = 2048; v.annotation = '';
    const d = fake.vms.get('1')!; d.name = 'lab-dc01'; d.numCpu = 2; d.memoryMB = 4096; d.annotation = 'Controlador de domínio'; d.power = 'poweredOn';
  };
  beforeEach(reset);

  it('lê resumo e hardware (discos e placas de rede; ignora outros dispositivos)', async () => {
    const p = make(); await p.connect();
    const d = await p.getVirtualMachineDetails('c1:1');
    expect(d).toMatchObject({
      id: 'c1:1', name: 'lab-dc01', powerState: 'on', numCpu: 2, coresPerSocket: 1, memoryMiB: 4096, ipAddress: '192.0.2.11',
      hostName: 'esxi-lab-01.local', guestOs: 'Microsoft Windows Server 2019 (64-bit)', toolsStatus: 'guestToolsRunning',
      annotation: 'Controlador de domínio', vmxPath: '[datastore1] lab-dc01/lab-dc01.vmx', cpuUsageMhz: 250, memoryUsageMiB: 1024,
    });
    expect(d.disks).toEqual([{ label: 'Hard disk 1', sizeGiB: 40, fileName: '[datastore1] lab-dc01/lab-dc01.vmdk' }]);
    expect(d.nics).toEqual([{ label: 'Network adapter 1', macAddress: '00:0c:29:aa:bb:01', network: 'VM Network', adapterType: 'Vmxnet3' }]);
  });
  it('VM desligada sem uso: campos ausentes ficam nulos (nada é inventado)', async () => {
    const p = make(); await p.connect();
    const d = await p.getVirtualMachineDetails('c1:3');
    expect(d).toMatchObject({ powerState: 'off', ipAddress: null, cpuUsageMhz: null, memoryUsageMiB: null, annotation: '' });
  });
  it('VM inexistente: erro claro', async () => {
    const p = make(); await p.connect();
    await expect(p.getVirtualMachineDetails('c1:999')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('edita nome, vCPUs, memória e anotações com a VM desligada (ordem do esquema respeitada)', async () => {
    const p = make(); await p.connect();
    const t = await p.reconfigureVirtualMachine('c1:3', { memoryMiB: 4096, name: 'lab-novo & <teste>', numCpu: 4, annotation: 'Nota\ncom <tags> & aspas "x"' });
    expect(t.state).toBe('succeeded');
    const v = fake.vms.get('3')!;
    expect(v).toMatchObject({ name: 'lab-novo & <teste>', numCpu: 4, memoryMB: 4096, annotation: 'Nota\ncom <tags> & aspas "x"' });
  });
  it('só nome/anotações podem mudar com a VM ligada; CPU/memória são recusadas pelo ESXi com erro claro', async () => {
    const p = make(); await p.connect();
    expect((await p.reconfigureVirtualMachine('c1:1', { annotation: 'novo texto' })).state).toBe('succeeded');
    expect(fake.vms.get('1')!.annotation).toBe('novo texto');
    await expect(p.reconfigureVirtualMachine('c1:1', { numCpu: 8 })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('recusou') });
    expect(fake.vms.get('1')!.numCpu).toBe(2);
  });
  it.each([
    [{ numCpu: 0 }], [{ numCpu: 129 }], [{ numCpu: 1.5 }], [{ memoryMiB: 3 }], [{ memoryMiB: 4097 }], [{ memoryMiB: 7000000 }],
    [{ name: '' }], [{ name: 'a/b' }], [{ name: 'x'.repeat(81) }], [{ annotation: 'x'.repeat(2001) }], [{}],
  ])('valida %j antes de enviar ao host', async (change) => {
    const p = make(); await p.connect();
    await expect(p.reconfigureVirtualMachine('c1:3', change)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(fake.stats.mutations).toEqual([]);
  });
  it('somente leitura bloqueia a edição e a capacidade editVm exige permissão', async () => {
    const ro = make(conn({ readOnly: true })); await ro.connect();
    await expect(ro.reconfigureVirtualMachine('c1:3', { numCpu: 2 })).rejects.toMatchObject({ code: 'PERMISSION' });
    expect((await ro.getCapabilities()).editVm.status).toBe('permission_required');
    expect((await make().getCapabilities()).editVm).toEqual({ status: 'supported' });
    expect(fake.stats.mutations).toEqual([]);
  });
});

describe('opções do servidor e edição ampliada (estilo vSphere)', () => {
  beforeEach(() => {
    const v = fake.vms.get('3')!;
    Object.assign(v, { name: 'lab-teste', numCpu: 1, memoryMB: 2048, annotation: '', guestId: 'windows2019srv_64Guest', coresPerSocket: 1, cpuHotAdd: false, memHotAdd: false, power: 'poweredOff' });
    v.cpuAlloc = { reservation: 0, limit: -1, level: 'normal', shares: 1000 }; v.memAlloc = { reservation: 0, limit: -1, level: 'normal', shares: 20480 };
  });

  it('lista os dispositivos (escondendo os de infraestrutura) com tipo e resumo', async () => {
    const p = make(); await p.connect();
    const d = await p.getVirtualMachineDetails('c1:3');
    expect(d.devices.filter((x) => !x.hidden).map((x) => [x.kind, x.label])).toEqual([
      ['video', 'Video card'], ['scsi', 'SCSI controller 0'], ['cdrom', 'CD/DVD drive 1'], ['disk', 'Hard disk 1'], ['floppy', 'Floppy drive 1'], ['nic', 'Network adapter 1']]);
    expect(d.devices.find((x) => x.kind === 'other')).toMatchObject({ hidden: true });
    expect(d).toMatchObject({ guestId: 'windows2019srv_64Guest', hardwareVersion: 'vmx-11', memoryHotAddEnabled: false, cpuHotAddEnabled: false });
    expect(d.cpuAllocation).toEqual({ reservation: 0, limit: -1, sharesLevel: 'normal', shares: 1000 });
    expect(d.memoryAllocation).toMatchObject({ shares: 20480 });
  });
  it('puxa do ESXi as opções por clique: SOs, vCPUs válidas, limites de memória e memória do host', async () => {
    const p = make(); await p.connect();
    const o = await p.getVmEditOptions('c1:3');
    expect(o.fromServer).toBe(true);
    expect(o.guestOsList.map((g) => g.id)).toEqual(['windows2019srv_64Guest', 'ubuntu64Guest', 'centos7_64Guest', 'otherGuest64']);
    expect(o.guestOsList[1]).toEqual({ id: 'ubuntu64Guest', family: 'linuxGuest', fullName: 'Ubuntu Linux (64-bit)' });
    expect(o.cpu).toEqual({ validCounts: [1, 2, 3, 4, 5, 6, 7, 8, 12, 16], maxCoresPerSocket: 16 });
    expect(o.memory).toEqual({ minMiB: 512, maxMiB: 6128000, recommendedMiB: 2048, hostPhysicalMiB: 32768 });
    expect(o).toMatchObject({ supportsCpuHotAdd: true, supportsMemoryHotAdd: true });
  });
  it('edita SO, soquetes×núcleos, hot-add e recursos (ordem do esquema respeitada)', async () => {
    const p = make(); await p.connect();
    const t = await p.reconfigureVirtualMachine('c1:3', {
      memoryAllocation: { reservation: 1024, limit: 4096, sharesLevel: 'high', shares: 40960 }, cpuHotAddEnabled: true, memoryHotAddEnabled: true,
      memoryMiB: 4096, coresPerSocket: 2, numCpu: 4, annotation: 'x', guestId: 'ubuntu64Guest', name: 'lab-ubuntu',
      cpuAllocation: { reservation: 500, limit: -1, sharesLevel: 'custom', shares: 1500 },
    });
    expect(t.state).toBe('succeeded');
    expect(fake.vms.get('3')).toMatchObject({
      name: 'lab-ubuntu', guestId: 'ubuntu64Guest', numCpu: 4, coresPerSocket: 2, memoryMB: 4096, cpuHotAdd: true, memHotAdd: true,
      cpuAlloc: { reservation: 500, limit: -1, level: 'custom', shares: 1500 }, memAlloc: { reservation: 1024, limit: 4096, level: 'high', shares: 40960 },
    });
  });
  it('recursos podem mudar com a VM ligada; SO e hardware não (o ESXi recusa com mensagem clara)', async () => {
    const p = make(); await p.connect();
    expect((await p.reconfigureVirtualMachine('c1:1', { cpuAllocation: { reservation: 0, limit: 2000, sharesLevel: 'low', shares: 1000 } })).state).toBe('succeeded');
    expect(fake.vms.get('1')!.cpuAlloc.limit).toBe(2000);
    await expect(p.reconfigureVirtualMachine('c1:1', { guestId: 'ubuntu64Guest' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
  it.each([
    [{ coresPerSocket: 0 }], [{ coresPerSocket: 3, numCpu: 4 }], [{ guestId: 'a b' }], [{ guestId: '' }],
    [{ cpuAllocation: { reservation: -1, limit: -1, sharesLevel: 'normal', shares: 1000 } }],
    [{ cpuAllocation: { reservation: 500, limit: 100, sharesLevel: 'normal', shares: 1000 } }],
    [{ memoryAllocation: { reservation: 0, limit: -5, sharesLevel: 'normal', shares: 1000 } }],
    [{ memoryAllocation: { reservation: 0, limit: -1, sharesLevel: 'extra' as never, shares: 1000 } }],
    [{ memoryAllocation: { reservation: 0, limit: -1, sharesLevel: 'custom', shares: 0 } }],
  ])('valida %j antes de enviar', async (change) => {
    const p = make(); await p.connect();
    await expect(p.reconfigureVirtualMachine('c1:3', change as never)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(fake.stats.mutations).toEqual([]);
  });
});

describe('dispositivos: adicionar, editar e remover (como o vSphere Client)', () => {
  beforeEach(() => {
    for (const id of ['1', '3']) { const v = fake.vms.get(id)!; v.devices = fake.defaultDevices(v.name, v.id); }
    fake.vms.get('3')!.power = 'poweredOff'; fake.stats.fileOps.length = 0;
  });
  const dev = async (p: EsxiProvider, kind: string) => (await p.getVirtualMachineDetails('c1:3')).devices.filter((d) => d.kind === kind);

  it('o host informa redes, datastores, ISOs e tipos de adaptador', async () => {
    const p = make(); await p.connect();
    const o = await p.getVmDeviceOptions('c1:3');
    expect(o.networks).toEqual(['VM Network', 'externa']);
    expect(o.datastores).toEqual([{ name: 'datastore1', capacityGiB: 500, freeGiB: 200 }]);
    expect(o.isoFiles).toEqual(['[datastore1] iso/debian-12.iso', '[datastore1] iso/ubuntu-24.04.iso']);
    expect(o.nicTypes).toEqual(['E1000', 'E1000e', 'Vmxnet3']);
  });
  it('placa de rede: adiciona, troca a rede (sem sobrar a referência antiga) e remove', async () => {
    const p = make(); await p.connect();
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-nic', adapterType: 'Vmxnet3', network: 'externa', startConnected: true }] });
    const nics = await dev(p, 'nic');
    expect(nics).toHaveLength(2);
    expect(nics[1]).toMatchObject({ label: 'Network adapter 2', network: 'externa', adapterType: 'Vmxnet3', startConnected: true });
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'edit-nic', key: 4000, network: 'externa', startConnected: false }] });
    const edited = (await dev(p, 'nic'))[0]!;
    expect(edited).toMatchObject({ network: 'externa', startConnected: false, macAddress: '00:0c:29:aa:bb:03' });
    expect(fake.vms.get('3')!.devices.find((d) => d.includes('<key>4000</key>'))).not.toContain('network-1');
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'remove-device', key: nics[1]!.key }] });
    expect(await dev(p, 'nic')).toHaveLength(1);
  });
  it('disco: adiciona (thin, no datastore escolhido), aumenta e remove apagando os arquivos', async () => {
    const p = make(); await p.connect();
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-disk', sizeGiB: 10, datastore: 'datastore1', provisioning: 'thin' }] });
    const disks = await dev(p, 'disk');
    expect(disks[1]).toMatchObject({ label: 'Hard disk 2', sizeGiB: 10, controllerKey: 1000, unitNumber: 1, provisioning: 'thin' });
    expect(disks[1]!.fileName).toMatch(/^\[datastore1\] lab-teste\/lab-teste_[0-9a-f]+\.vmdk$/);
    expect(fake.stats.fileOps).toContain('create');
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'extend-disk', key: 2000, sizeGiB: 60 }] });
    expect((await dev(p, 'disk'))[0]!.sizeGiB).toBe(60);
    expect(fake.vms.get('3')!.devices.find((d) => d.includes('<key>2000</key>'))).toContain('<capacityInBytes>64424509440</capacityInBytes>');
    await expect(p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'extend-disk', key: 2000, sizeGiB: 20 }] })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('AUMENTAR') });
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'remove-disk', key: disks[1]!.key, deleteFiles: true }] });
    expect(await dev(p, 'disk')).toHaveLength(1);
    expect(fake.stats.fileOps).toContain('destroy');
  });
  it('CD/DVD: Client Device ↔ ISO do datastore, mesmo com a VM ligada; adiciona outra unidade até esgotar as portas IDE', async () => {
    const p = make(); await p.connect();
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'edit-cdrom', key: 3002, mode: 'iso', isoPath: '[datastore1] iso/ubuntu-24.04.iso', startConnected: true }] });
    expect((await dev(p, 'cdrom'))[0]).toMatchObject({ backing: 'iso', isoPath: '[datastore1] iso/ubuntu-24.04.iso', startConnected: true });
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'edit-cdrom', key: 3002, mode: 'client', startConnected: false }] });
    expect((await dev(p, 'cdrom'))[0]).toMatchObject({ backing: 'client' });
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-cdrom', mode: 'client', startConnected: false }] });
    expect(await dev(p, 'cdrom')).toHaveLength(2);
    await expect(p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-cdrom', mode: 'client', startConnected: false }] })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('IDE') });
    await p.connect();
    fake.vms.get('3')!.power = 'poweredOn';
    expect((await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'edit-cdrom', key: 3002, mode: 'iso', isoPath: '[datastore1] iso/debian-12.iso', startConnected: true }] })).state).toBe('succeeded');
  });
  it('disquete, controlador SCSI e vídeo', async () => {
    const p = make(); await p.connect();
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-floppy' }, { op: 'add-scsi', scsiType: 'pvscsi' }, { op: 'edit-video', videoRamKiB: 16384 }] });
    expect(await dev(p, 'floppy')).toHaveLength(2);
    const scsi = await dev(p, 'scsi');
    expect(scsi[1]).toMatchObject({ busNumber: 1, scsiType: 'VMware Paravirtual' });
    expect((await dev(p, 'video'))[0]).toMatchObject({ videoRamKiB: 16384 });
    await p.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'remove-device', key: scsi[1]!.key }, { op: 'remove-device', key: 8000 }] });
    expect(await dev(p, 'scsi')).toHaveLength(1);
    expect(await dev(p, 'floppy')).toHaveLength(1);
  });
  it('VM ligada: o ESXi recusa hardware (erro claro, nada muda)', async () => {
    const p = make(); await p.connect();
    await expect(p.reconfigureVirtualMachine('c1:1', { deviceChanges: [{ op: 'add-nic', adapterType: 'E1000', network: 'externa', startConnected: true }] })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('recusou') });
    expect(await (async () => (await p.getVirtualMachineDetails('c1:1')).devices.filter((d) => d.kind === 'nic').length)()).toBe(1);
  });
  it.each([
    [{ op: 'edit-nic', key: 999, network: 'x' }], [{ op: 'remove-device', key: 100 }], [{ op: 'extend-disk', key: 4000, sizeGiB: 99 }],
    [{ op: 'add-disk', sizeGiB: 0, datastore: 'datastore1', provisioning: 'thin' }], [{ op: 'add-disk', sizeGiB: 5, datastore: 'a]b', provisioning: 'thin' }],
    [{ op: 'add-nic', adapterType: 'Foo', network: 'x', startConnected: true }], [{ op: 'add-nic', adapterType: 'E1000', network: '', startConnected: true }],
    [{ op: 'edit-cdrom', key: 3002, mode: 'iso', isoPath: '/etc/passwd', startConnected: true }], [{ op: 'add-scsi', scsiType: 'x' }], [{ op: 'edit-video', videoRamKiB: 1 }],
    [{ op: 'inventado' }],
  ])('valida %j antes de enviar', async (c) => {
    const p = make(); await p.connect();
    await expect(p.reconfigureVirtualMachine('c1:3', { deviceChanges: [c as never] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(fake.stats.mutations).toEqual([]);
  });
  it('somente leitura bloqueia dispositivos', async () => {
    const ro = make(conn({ readOnly: true })); await ro.connect();
    await expect(ro.reconfigureVirtualMachine('c1:3', { deviceChanges: [{ op: 'add-floppy' }] })).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(fake.stats.mutations).toEqual([]);
  });
});

describe('console WebMKS', () => {
  const until = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout aguardando condição'); await new Promise((r) => setTimeout(r, 10)); } };
  beforeEach(() => { fake.vms.get('1')!.power = 'poweredOn'; fake.vms.get('1')!.extra = {}; fake.console.clientCutTexts.length = 0; fake.console.keys.length = 0; fake.console.pointers.length = 0; fake.console.requireProtocol = true; });

  async function open(p: EsxiProvider, ticketOverride?: string, pin = fake.fingerprint) {
    const d = await p.openConsole('c1:1');
    if (d.kind !== 'embedded-webmks') throw new Error('esperava webmks');
    const got: Buffer[] = []; let closed = '';
    const ch = await openWebmksChannel({ host: d.host, port: d.port, pin, ticket: ticketOverride ?? d.ticket, onData: (x) => got.push(Buffer.from(x)), onClose: (r) => { closed = r; } });
    return { d, ch, all: () => Buffer.concat(got), closed: () => closed };
  }

  it('abre o canal, fala RFB (versão, segurança, init, quadro), envia teclado/mouse e troca copiar/colar nos DOIS sentidos', async () => {
    const p = make(); await p.connect();
    const c = await open(p);
    expect(c.d.ticket).toMatch(/^cst-/);
    await until(() => c.all().toString('latin1').startsWith('RFB 003.008'));
    c.ch.send(Buffer.from('RFB 003.008\n'));
    await until(() => c.all().length >= 14); c.ch.send(Buffer.from([1]));
    await until(() => c.all().length >= 18); c.ch.send(Buffer.from([1]));
    await until(() => c.all().length >= 18 + 24 + 7);
    const before = c.all().length;
    c.ch.send(Buffer.from([3, 0, 0, 0, 0, 0, 0x01, 0x40, 0, 0xc8])); // atualização completa 320x200
    await until(() => c.all().length >= before + 16 + 320 * 200 * 4);
    expect(fake.console.versionsSeen).toEqual(['RFB 003.008']);
    c.ch.send(Buffer.from([4, 1, 0, 0, 0, 0, 0xff, 0x0d])); // Enter pressionado
    c.ch.send(Buffer.from([5, 1, 0, 10, 0, 20]));
    const txt = Buffer.from('colado do PC'); const cut = Buffer.alloc(8); cut[0] = 6; cut.writeUInt32BE(txt.length, 4);
    c.ch.send(Buffer.concat([cut, txt]));
    await until(() => fake.console.clientCutTexts.length === 1 && fake.console.keys.length === 1 && fake.console.pointers.length === 1);
    expect(fake.console.keys[0]).toEqual({ down: true, key: 0xff0d });
    expect(fake.console.pointers[0]).toEqual({ mask: 1, x: 10, y: 20 });
    expect(fake.console.clientCutTexts[0]).toBe('colado do PC');
    const n = c.all().length; fake.console.sendCutText('copiado da VM');
    await until(() => c.all().length > n);
    expect(c.all().subarray(n).toString('latin1')).toContain('copiado da VM');
    c.ch.close();
  });
  it('o ticket é de uso único e ticket errado é recusado', async () => {
    const p = make(); await p.connect();
    const c = await open(p); c.ch.close();
    await expect(openWebmksChannel({ host: fake.host, port: fake.port, pin: fake.fingerprint, ticket: c.d.ticket, onData: () => undefined, onClose: () => undefined })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(open(p, 'cst-inventado')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });
  it('fingerprint errada: não envia o ticket (nenhum WebSocket chega ao host)', async () => {
    const p = make(); await p.connect();
    const before = fake.console.connections;
    await expect(open(p, undefined, 'AA:'.repeat(31) + 'AA')).rejects.toMatchObject({ code: 'TLS_TRUST' });
    expect(fake.console.connections).toBe(before);
  });
  it('VM desligada: o ESXi recusa o ticket com mensagem clara', async () => {
    const p = make(); await p.connect();
    fake.vms.get('1')!.power = 'poweredOff';
    await expect(p.openConsole('c1:1')).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('recusou') });
  });
  it('o ESXi encerrando o console avisa quem chamou', async () => {
    const p = make(); await p.connect();
    const c = await open(p);
    await until(() => c.all().length > 0);
    c.ch.close();
    await until(() => c.closed() !== '');
    expect(c.closed()).toMatch(/Console encerrado/);
  });
  it('copiar/colar: habilita e desabilita na VM (isolation.tools.*), na ordem do esquema', async () => {
    const p = make(); await p.connect();
    expect((await p.getVirtualMachineDetails('c1:1')).clipboardEnabled).toBe(false);
    await p.reconfigureVirtualMachine('c1:1', { memoryAllocation: { reservation: 0, limit: -1, sharesLevel: 'normal', shares: 1000 }, clipboardEnabled: true });
    expect(fake.vms.get('1')!.extra).toMatchObject({ 'isolation.tools.copy.disable': 'FALSE', 'isolation.tools.paste.disable': 'FALSE', 'isolation.tools.setGUIOptions.enable': 'TRUE' });
    expect((await p.getVirtualMachineDetails('c1:1')).clipboardEnabled).toBe(true);
    await p.reconfigureVirtualMachine('c1:1', { clipboardEnabled: false });
    expect((await p.getVirtualMachineDetails('c1:1')).clipboardEnabled).toBe(false);
  });
});
