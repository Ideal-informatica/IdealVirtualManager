import {
  AuthenticationError, NIC_TYPES, NotFoundError, PermissionError, ValidationError,
  buildCapabilityMatrix, permissionRequired, supported,
  type CapabilityMatrix, type Connection, type ConnectivityResult, type ConsoleDescriptor, type Datastore,
  type Host, type Metric, type Network, type PowerAction, type PowerState, type Provider,
  type ProviderVersionInfo, type Snapshot, type Task, type TaskState, type VirtualMachine,
  type DatastoreOption, type DeviceKind, type GuestOsOption, type NicType, type VmDeviceOptions, type ResourceAllocation, type SharesLevel, type VmConfigChange, type VmDetails, type VmDevice,
  type VmDisk, type VmEditOptions, type VmNic,
} from '@ivm/core';
import type { Logger } from '@ivm/security';
import { buildDeviceChanges, extractRawDevices } from './devices';
import { VimClient } from './vim-client';
import { guestClipboard, type GuestClipboardAction, type GuestClipboardCredentials } from './guest-clipboard';
import { EsxiDatastoreBrowser } from './datastores';
import { asArray, deepFind, esc, get, isObj, isMoRef, str, text } from './xml';

export interface EsxiProviderOptions {
  connection: Connection; secret: string; logger?: Logger; now?: () => Date;
  pollIntervalMs?: number; taskTimeoutMs?: number; requestTimeoutMs?: number;
}

const MOID = /^[A-Za-z0-9._-]{1,64}$/;
const POWER: Record<string, PowerState> = { poweredOn: 'on', poweredOff: 'off', suspended: 'suspended' };
const TASK_STATE: Record<string, TaskState> = { queued: 'queued', running: 'running', success: 'succeeded', error: 'failed' };
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const num = (v: unknown): number | null => { const s = text(v); if (s === undefined) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };

const SCSI_LABEL: Record<string, string> = {
  VirtualLsiLogicController: 'LSI Logic Parallel', VirtualLsiLogicSASController: 'LSI Logic SAS',
  ParaVirtualSCSIController: 'VMware Paravirtual', VirtualBusLogicController: 'BusLogic Parallel',
};
function deviceOf(dev: unknown, type: string, label: string): VmDevice {
  const kind = kindOf(type, get(dev, 'macAddress') !== undefined);
  const d: VmDevice = {
    key: num(get(dev, 'key')) ?? 0, kind, label, summary: str(dev, 'deviceInfo', 'summary') ?? '', hidden: HIDDEN_DEVICES.test(type),
    controllerKey: num(get(dev, 'controllerKey')), unitNumber: num(get(dev, 'unitNumber')),
  };
  const bType = String(get(dev, 'backing', '@_type') ?? '');
  const conn = get(dev, 'connectable');
  if (conn !== undefined) { d.connected = bool(get(conn, 'connected')) ?? false; d.startConnected = bool(get(conn, 'startConnected')) ?? false; }
  if (kind === 'nic') { d.network = str(dev, 'backing', 'deviceName') ?? ''; d.adapterType = type.replace(/^Virtual/, ''); d.macAddress = str(dev, 'macAddress') ?? ''; }
  if (kind === 'disk') {
    const kb = num(get(dev, 'capacityInKB'));
    d.sizeGiB = kb === null ? 0 : Math.round((kb / 1048576) * 100) / 100; d.fileName = str(dev, 'backing', 'fileName') ?? '';
    d.provisioning = bool(get(dev, 'backing', 'thinProvisioned')) ? 'thin' : bool(get(dev, 'backing', 'eagerlyScrub')) ? 'thick-eager' : 'thick-lazy';
  }
  if (kind === 'cdrom' || kind === 'floppy') {
    d.backing = /Iso|Image/.test(bType) ? 'iso' : /RemotePassthrough|RemoteDevice/.test(bType) ? 'client' : 'other';
    if (d.backing === 'iso') d.isoPath = str(dev, 'backing', 'fileName') ?? '';
  }
  if (kind === 'video') { const v = num(get(dev, 'videoRamSizeInKB')); if (v !== null) d.videoRamKiB = v; }
  if (kind === 'scsi') { const b = num(get(dev, 'busNumber')); if (b !== null) d.busNumber = b; d.scsiType = SCSI_LABEL[type] ?? type; }
  return d;
}
function clipboardOf(v: unknown): boolean {
  const opts = new Map<string, string>();
  for (const o of asArray(get(v, 'OptionValue'))) { const k = str(o, 'key'); if (k) opts.set(k.toLowerCase(), (text(get(o, 'value')) ?? '').toLowerCase()); }
  return opts.get('isolation.tools.copy.disable') === 'false' && opts.get('isolation.tools.paste.disable') === 'false';
}
const bool = (v: unknown): boolean | null => { const t = text(v); return t === 'true' ? true : t === 'false' ? false : null; };
const HIDDEN_DEVICES = /PCIController|IDEController|PS2Controller|SIOController|Keyboard|PointingDevice|PCIPassthrough|VirtualMachineVMIROM/;
function kindOf(type: string, hasMac: boolean): DeviceKind {
  if (type === 'VirtualDisk') return 'disk';
  if (type === 'VirtualCdrom') return 'cdrom';
  if (type === 'VirtualFloppy') return 'floppy';
  if (hasMac || /^Virtual(E1000|Vmxnet|PCNet|Sriov)/.test(type)) return 'nic'; // NIC nova ainda não tem MAC
  if (/VideoCard/.test(type)) return 'video';
  if (/VMCIDevice/.test(type)) return 'vmci';
  if (/SCSIController|LsiLogic|BusLogic|ParaVirtualSCSI/.test(type)) return 'scsi';
  return 'other';
}
function allocOf(p: Record<string, unknown>, prefix: string): ResourceAllocation | null {
  const res = num(p[`${prefix}.reservation`]); const lim = num(p[`${prefix}.limit`]);
  const level = text(p[`${prefix}.shares.level`]); const sh = num(p[`${prefix}.shares.shares`]);
  if (res === null && lim === null && level === undefined) return null;
  const lv: SharesLevel = level === 'low' || level === 'normal' || level === 'high' || level === 'custom' ? level : 'normal';
  return { reservation: res ?? 0, limit: lim ?? -1, sharesLevel: lv, shares: sh ?? 0 };
}
const allocXml = (tag: string, a: ResourceAllocation) =>
  `<${tag}><reservation>${a.reservation}</reservation><limit>${a.limit}</limit><shares><shares>${a.shares}</shares><level>${a.sharesLevel}</level></shares></${tag}>`;
function checkAlloc(a: ResourceAllocation, what: string) {
  if (!Number.isInteger(a.reservation) || a.reservation < 0) throw new ValidationError(`Reserva de ${what} inválida.`);
  if (!Number.isInteger(a.limit) || (a.limit !== -1 && a.limit < 0)) throw new ValidationError(`Limite de ${what} inválido (use -1 para ilimitado).`);
  if (a.limit !== -1 && a.limit < a.reservation) throw new ValidationError(`O limite de ${what} não pode ser menor que a reserva.`);
  if (!['low', 'normal', 'high', 'custom'].includes(a.sharesLevel) || !Number.isInteger(a.shares) || a.shares < 1) throw new ValidationError(`Shares de ${what} inválidos.`);
}

export class EsxiProvider implements Provider {
  readonly platform = 'esxi' as const;
  readonly simulated = false;
  private readonly client: VimClient;
  readonly datastores: EsxiDatastoreBrowser;
  private readonly conn: Connection;
  private readonly now: () => Date;

  constructor(private readonly o: EsxiProviderOptions) {
    this.conn = o.connection;
    this.now = o.now ?? (() => new Date());
    this.client = new VimClient({
      host: this.conn.host, port: this.conn.port, pin: this.conn.tlsFingerprintSha256,
      ...(o.requestTimeoutMs ? { timeoutMs: o.requestTimeoutMs } : {}), ...(o.logger ? { logger: o.logger } : {}),
    });
    this.datastores=new EsxiDatastoreBrowser(this.client,this.conn.id,this.conn.readOnly,o.pollIntervalMs);
  }

  private id(moid: string) { return `${this.conn.id}:${moid}`; }
  private moid(id: string): string {
    const m = id.startsWith(`${this.conn.id}:`) ? id.slice(this.conn.id.length + 1) : id;
    if (!MOID.test(m)) throw new ValidationError('Identificador de objeto inválido.');
    return m;
  }
  private assertWritable(what: string) {
    if (this.conn.readOnly) throw new PermissionError(`${what}: a conexão está em modo somente leitura. Desative esse modo nas configurações da conexão.`);
  }

  async connect() {
    if (!this.conn.username) throw new AuthenticationError('Usuário não informado para a conexão ESXi.');
    if (!this.o.secret) throw new AuthenticationError('Nenhuma senha cadastrada para esta conexão.');
    await this.client.login(this.conn.username, this.o.secret);
  }
  async validateCredentials() { /* o login em connect() já valida */ }
  async disconnect() { await this.client.logout(); }

  async testConnectivity(): Promise<ConnectivityResult> {
    const t0 = Date.now();
    const c = await this.client.serviceContent();
    return { ok: true, latencyMs: Date.now() - t0, simulated: false, message: `Conectado a ${c.fullName} (API ${c.apiVersion}).` };
  }

  async getVersionInfo(): Promise<ProviderVersionInfo> {
    const c = await this.client.serviceContent();
    return { product: c.fullName, version: c.version, apiVersion: c.apiVersion, tested: c.apiVersion === '6.5' };
  }

  async getCapabilities(): Promise<CapabilityMatrix> {
    const w = this.conn.readOnly ? permissionRequired('Conexão em modo somente leitura.') : supported();
    return buildCapabilityMatrix({
      inventory: supported(), editVm: w, powerOn: w, shutdownGuest: w, powerOffForced: w, reboot: w, suspend: w,
      snapshotList: supported(), snapshotCreate: w, snapshotRevert: w, snapshotDelete: w,
      console: supported(),
    });
  }

  async listHosts(): Promise<Host[]> {
    return (await this.client.listObjects('HostSystem', ['name'])).map((h) => ({
      id: this.id(h.id), connectionId: this.conn.id, name: text(h.props['name']) ?? h.id, platform: 'esxi' as const,
    }));
  }

  private toVm(o: { id: string; props: Record<string, unknown> }): VirtualMachine {
    const nonnegative = (v: unknown) => { const n=num(v); return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null; };
    const used=nonnegative(o.props['summary.storage.committed']);
    const uncommitted=nonnegative(o.props['summary.storage.uncommitted']);
    return {
      id: this.id(o.id), connectionId: this.conn.id, hostId: this.id(text(o.props['runtime.host']) ?? ''),
      name: text(o.props['name']) ?? o.id, platform: 'esxi', kind: 'vm-vmware',
      powerState: POWER[text(o.props['runtime.powerState']) ?? ''] ?? 'unknown',
      ipAddress: text(o.props['guest.ipAddress']) ?? null,
      usedBytes: used, provisionedBytes: used !== null && uncommitted !== null && Number.isSafeInteger(used+uncommitted) ? used+uncommitted : null,
      memoryMiB: nonnegative(o.props['config.hardware.memoryMB']), dnsName: text(o.props['guest.hostName']) || null,
    };
  }
  private static VM_PATHS = ['name', 'runtime.powerState', 'runtime.host', 'guest.ipAddress', 'config.template', 'summary.storage.committed', 'summary.storage.uncommitted', 'config.hardware.memoryMB', 'guest.hostName'];

  async listVirtualMachines(): Promise<VirtualMachine[]> {
    const all = await this.client.listObjects('VirtualMachine', EsxiProvider.VM_PATHS);
    return all.filter((v) => text(v.props['config.template']) !== 'true').map((v) => this.toVm(v));
  }
  async getVirtualMachine(vmId: string): Promise<VirtualMachine> {
    const o = await this.client.getObject('VirtualMachine', this.moid(vmId), EsxiProvider.VM_PATHS);
    if (!o) throw new NotFoundError('Máquina virtual não encontrada no ESXi.');
    return this.toVm(o);
  }
  async getPowerState(vmId: string) { return (await this.getVirtualMachine(vmId)).powerState; }

  private static DETAIL_PATHS = [
    'name', 'runtime.powerState', 'runtime.host', 'guest.ipAddress', 'guest.guestFullName', 'guest.toolsRunningStatus',
    'config.guestFullName', 'config.hardware.numCPU', 'config.hardware.numCoresPerSocket', 'config.hardware.memoryMB',
    'config.annotation', 'config.files.vmPathName', 'summary.quickStats.overallCpuUsage', 'summary.quickStats.guestMemoryUsage',
    'config.hardware.device', 'config.guestId', 'config.version', 'config.memoryHotAddEnabled', 'config.cpuHotAddEnabled',
    'config.cpuAllocation.reservation', 'config.cpuAllocation.limit', 'config.cpuAllocation.shares.level', 'config.cpuAllocation.shares.shares',
    'config.memoryAllocation.reservation', 'config.memoryAllocation.limit', 'config.memoryAllocation.shares.level', 'config.memoryAllocation.shares.shares', 'config.extraConfig',
  ];

  async getVirtualMachineDetails(vmId: string): Promise<VmDetails> {
    const id = this.moid(vmId);
    const o = await this.client.getObject('VirtualMachine', id, EsxiProvider.DETAIL_PATHS);
    if (!o) throw new NotFoundError('Máquina virtual não encontrada no ESXi.');
    const p = o.props;
    const hostMoid = text(p['runtime.host']);
    let hostName: string | null = null;
    if (hostMoid) {
      try { hostName = text((await this.client.getObject('HostSystem', hostMoid, ['name']))?.props['name']) ?? null; } catch { hostName = null; }
    }
    const disks: VmDisk[] = [];
    const nics: VmNic[] = [];
    const devices: VmDevice[] = [];
    for (const dev of asArray(get(p['config.hardware.device'], 'VirtualDevice'))) {
      const type = String(get(dev, '@_type') ?? '');
      const label = str(dev, 'deviceInfo', 'label') ?? type;
      devices.push(deviceOf(dev, type, label));
      if (type === 'VirtualDisk') {
        const kb = num(get(dev, 'capacityInKB'));
        disks.push({ label, sizeGiB: kb === null ? 0 : Math.round((kb / 1048576) * 100) / 100, fileName: str(dev, 'backing', 'fileName') ?? '' });
      } else if (kindOf(type, get(dev, 'macAddress') !== undefined) === 'nic') {
        nics.push({
          label, macAddress: str(dev, 'macAddress') ?? '', adapterType: type.replace(/^Virtual/, ''),
          network: str(dev, 'backing', 'deviceName') ?? str(dev, 'deviceInfo', 'summary') ?? '',
        });
      }
    }
    return {
      id: vmId, name: text(p['name']) ?? id, powerState: POWER[text(p['runtime.powerState']) ?? ''] ?? 'unknown',
      guestOs: text(p['config.guestFullName']) ?? text(p['guest.guestFullName']) ?? null, toolsStatus: text(p['guest.toolsRunningStatus']) ?? null,
      ipAddress: text(p['guest.ipAddress']) ?? null, hostName, numCpu: num(p['config.hardware.numCPU']),
      coresPerSocket: num(p['config.hardware.numCoresPerSocket']), memoryMiB: num(p['config.hardware.memoryMB']),
      cpuUsageMhz: num(p['summary.quickStats.overallCpuUsage']), memoryUsageMiB: num(p['summary.quickStats.guestMemoryUsage']),
      annotation: text(p['config.annotation']) ?? '', vmxPath: text(p['config.files.vmPathName']) ?? null, disks, nics,
      guestId: text(p['config.guestId']) ?? null, hardwareVersion: text(p['config.version']) ?? null,
      memoryHotAddEnabled: bool(p['config.memoryHotAddEnabled']), cpuHotAddEnabled: bool(p['config.cpuHotAddEnabled']),
      cpuAllocation: allocOf(p, 'config.cpuAllocation'), memoryAllocation: allocOf(p, 'config.memoryAllocation'), devices,
      clipboardEnabled: clipboardOf(p['config.extraConfig']),
    };
  }

  async guestClipboard(vmId:string,credentials:GuestClipboardCredentials,action:GuestClipboardAction,contents?:string,signal?:AbortSignal):Promise<string>{
    this.assertWritable('Clipboard da VM');
    return guestClipboard(this.client,this.moid(vmId),credentials,action,contents,signal);
  }

  /** Edita nome, vCPUs, memória e anotações (ReconfigVM_Task). A ordem dos elementos segue o esquema VIM (gSOAP é estrito). */
  async reconfigureVirtualMachine(vmId: string, change: VmConfigChange): Promise<Task> {
    this.assertWritable('Edição da VM');
    const id = this.moid(vmId);
    const parts: string[] = [];
    if (change.name !== undefined) {
      const n = change.name.trim();
      if (n.length < 1 || n.length > 80 || /[\\/%]/.test(n)) throw new ValidationError('Nome inválido: use de 1 a 80 caracteres, sem \\, / ou %.');
      parts.push(`<name>${esc(n)}</name>`);
    }
    if (change.guestId !== undefined) {
      if (!/^[A-Za-z0-9_]{1,64}$/.test(change.guestId)) throw new ValidationError('Sistema operacional convidado inválido.');
      parts.push(`<guestId>${change.guestId}</guestId>`);
    }
    if (change.annotation !== undefined) {
      if (change.annotation.length > 2000) throw new ValidationError('As anotações aceitam até 2000 caracteres.');
      parts.push(`<annotation>${esc(change.annotation)}</annotation>`);
    }
    if (change.numCpu !== undefined) {
      if (!Number.isInteger(change.numCpu) || change.numCpu < 1 || change.numCpu > 128) throw new ValidationError('vCPUs deve ser um inteiro de 1 a 128.');
      parts.push(`<numCPUs>${change.numCpu}</numCPUs>`);
    }
    if (change.coresPerSocket !== undefined) {
      if (!Number.isInteger(change.coresPerSocket) || change.coresPerSocket < 1 || change.coresPerSocket > 128) throw new ValidationError('Núcleos por soquete deve ser um inteiro de 1 a 128.');
      if (change.numCpu !== undefined && change.numCpu % change.coresPerSocket !== 0) throw new ValidationError('O total de vCPUs deve ser múltiplo dos núcleos por soquete.');
      parts.push(`<numCoresPerSocket>${change.coresPerSocket}</numCoresPerSocket>`);
    }
    if (change.memoryMiB !== undefined) {
      if (!Number.isInteger(change.memoryMiB) || change.memoryMiB < 4 || change.memoryMiB > 6128000 || change.memoryMiB % 4 !== 0) {
        throw new ValidationError('Memória deve ser um múltiplo de 4 MiB, entre 4 e 6.128.000 MiB.');
      }
      parts.push(`<memoryMB>${change.memoryMiB}</memoryMB>`);
    }
    if (change.memoryHotAddEnabled !== undefined) parts.push(`<memoryHotAddEnabled>${change.memoryHotAddEnabled}</memoryHotAddEnabled>`);
    if (change.cpuHotAddEnabled !== undefined) parts.push(`<cpuHotAddEnabled>${change.cpuHotAddEnabled}</cpuHotAddEnabled>`);
    if (change.deviceChanges?.length) {
      if (change.deviceChanges.length > 20) throw new ValidationError('Alterações demais de uma vez (máximo 20 dispositivos).');
      const info = await this.client.getObject('VirtualMachine', id, ['name', 'config.files.vmPathName']);
      const rawText = await this.client.retrieveText('VirtualMachine', ['config.hardware.device'], `<objectSet><obj type="VirtualMachine">${esc(id)}</obj></objectSet>`);
      parts.push(buildDeviceChanges(change.deviceChanges, extractRawDevices(rawText), { vmName: text(info?.props['name']) ?? id, vmxPath: text(info?.props['config.files.vmPathName']) ?? null }));
    }
    if (change.cpuAllocation) { checkAlloc(change.cpuAllocation, 'CPU'); parts.push(allocXml('cpuAllocation', change.cpuAllocation)); }
    if (change.memoryAllocation) { checkAlloc(change.memoryAllocation, 'memória'); parts.push(allocXml('memoryAllocation', change.memoryAllocation)); }
    if (change.clipboardEnabled !== undefined) {
      const dis = change.clipboardEnabled ? 'FALSE' : 'TRUE';
      for (const [k, v] of [['isolation.tools.copy.disable', dis], ['isolation.tools.paste.disable', dis], ['isolation.tools.setGUIOptions.enable', change.clipboardEnabled ? 'TRUE' : 'FALSE']] as const) {
        parts.push(`<extraConfig><key>${k}</key><value xsi:type="xsd:string">${v}</value></extraConfig>`);
      }
    }
    if (parts.length === 0) throw new ValidationError('Nenhuma alteração informada.');
    return this.runTask('ReconfigVM_Task', 'VirtualMachine', id, `<spec>${parts.join('')}</spec>`);
  }

  /** Lê do próprio host o que esta VM pode ter (QueryConfigOption): SOs, vCPUs válidas, limites de memória. */
  async getVmEditOptions(vmId: string): Promise<VmEditOptions> {
    const id = this.moid(vmId);
    const vm = await this.client.getObject('VirtualMachine', id, ['environmentBrowser', 'config.guestId', 'runtime.host']);
    if (!vm) throw new NotFoundError('Máquina virtual não encontrada no ESXi.');
    const hostId = text(vm.props['runtime.host']);
    let hostPhysicalMiB: number | null = null;
    if (hostId) {
      try {
        const bytes = num((await this.client.getObject('HostSystem', hostId, ['summary.hardware.memorySize']))?.props['summary.hardware.memorySize']);
        hostPhysicalMiB = bytes === null ? null : Math.round(bytes / MIB);
      } catch { hostPhysicalMiB = null; }
    }
    const fallback: VmEditOptions = {
      fromServer: false, guestOsList: [],
      memory: { minMiB: 4, maxMiB: 6128000, recommendedMiB: null, hostPhysicalMiB },
      cpu: { validCounts: Array.from({ length: 8 }, (_, i) => i + 1), maxCoresPerSocket: 8 },
      supportsCpuHotAdd: null, supportsMemoryHotAdd: null,
    };
    const eb = text(vm.props['environmentBrowser']);
    if (!eb || !MOID.test(eb)) return fallback;
    try {
      const r = await this.client.call('QueryConfigOption', 'EnvironmentBrowser', eb);
      const ro = get(r, 'returnval');
      const hw = get(ro, 'hardwareOptions');
      const list = asArray(get(ro, 'guestOSDescriptor')).filter(isObj);
      if (list.length === 0) return fallback;
      const guestOsList: GuestOsOption[] = list.map((g) => ({ id: str(g, 'id') ?? '', family: str(g, 'family') ?? 'otherGuestFamily', fullName: str(g, 'fullName') ?? str(g, 'id') ?? '' })).filter((g) => g.id);
      const cur = list.find((g) => str(g, 'id') === text(vm.props['config.guestId']));
      const counts = asArray(get(hw, 'numCPU')).map((x) => Number(text(x))).filter((n) => Number.isInteger(n) && n > 0);
      const maxCores = num(get(hw, 'numCoresPerSocket', 'max'));
      return {
        fromServer: true, guestOsList,
        memory: {
          minMiB: num(get(cur, 'supportedMinMemMB')) ?? num(get(hw, 'memoryMB', 'min')) ?? 4,
          maxMiB: num(get(cur, 'supportedMaxMemMB')) ?? num(get(hw, 'memoryMB', 'max')) ?? 6128000,
          recommendedMiB: num(get(cur, 'recommendedMemMB')), hostPhysicalMiB,
        },
        cpu: { validCounts: counts.length ? counts : fallback.cpu.validCounts, maxCoresPerSocket: maxCores ?? 128 },
        supportsCpuHotAdd: cur ? bool(get(cur, 'supportsCpuHotAdd')) : null, supportsMemoryHotAdd: cur ? bool(get(cur, 'supportsMemoryHotAdd')) : null,
      };
    } catch (e) {
      this.o.logger?.warn('QueryConfigOption falhou; usando limites padrão', { err: e });
      return fallback;
    }
  }

  /** Redes, datastores, ISOs e tipos de NIC oferecidos pelo próprio host (para escolher por clique). */
  async getVmDeviceOptions(vmId: string): Promise<VmDeviceOptions> {
    const id = this.moid(vmId);
    const networks = (await this.client.listObjects('Network', ['name'])).map((n) => text(n.props['name']) ?? '').filter(Boolean).sort();
    const stores = await this.client.listObjects('Datastore', ['name', 'browser', 'summary.capacity', 'summary.freeSpace', 'summary.accessible']);
    const datastores: DatastoreOption[] = stores.filter((d) => text(d.props['summary.accessible']) !== 'false').map((d) => ({
      name: text(d.props['name']) ?? d.id, capacityGiB: Math.round((num(d.props['summary.capacity']) ?? 0) / GIB), freeGiB: Math.round((num(d.props['summary.freeSpace']) ?? 0) / GIB),
    }));
    const isoFiles: string[] = [];
    for (const d of stores.slice(0, 8)) {
      const browser = text(d.props['browser']); const dsName = text(d.props['name']);
      if (!browser || !dsName || !MOID.test(browser) || text(d.props['summary.accessible']) === 'false') continue;
      try {
        const r = await this.client.call('SearchDatastoreSubFolders_Task', 'HostDatastoreBrowser', browser,
          `<datastorePath>[${esc(dsName)}]</datastorePath><searchSpec><query xsi:type="IsoImageFileQuery"></query><details><fileType>true</fileType><fileSize>false</fileSize><modification>false</modification><fileOwner>false</fileOwner></details><matchPattern>*.iso</matchPattern></searchSpec>`);
        const taskId = str(r, 'returnval');
        if (!taskId || (await this.waitTask(taskId)).state !== 'succeeded') continue;
        const t = await this.client.getObject('Task', taskId, ['info.result']);
        for (const res of asArray(get(t?.props['info.result'], 'HostDatastoreBrowserSearchResults'))) {
          const folder = str(res, 'folderPath') ?? `[${dsName}]`;
          for (const f of asArray(get(res, 'file'))) {
            const name = str(f, 'path'); if (!name) continue;
            isoFiles.push(folder.endsWith(']') ? `${folder} ${name}` : folder.endsWith('/') ? `${folder}${name}` : `${folder}/${name}`);
          }
        }
      } catch (e) { this.o.logger?.warn('busca de ISO falhou', { err: e }); }
      if (isoFiles.length >= 300) break;
    }
    let nicTypes: NicType[] = ['E1000', 'E1000e', 'Vmxnet3'];
    try {
      const vm = await this.client.getObject('VirtualMachine', id, ['environmentBrowser', 'config.guestId']);
      const eb = text(vm?.props['environmentBrowser']);
      if (eb && MOID.test(eb)) {
        const ro = get(await this.client.call('QueryConfigOption', 'EnvironmentBrowser', eb), 'returnval');
        const cur = asArray(get(ro, 'guestOSDescriptor')).find((g) => str(g, 'id') === text(vm?.props['config.guestId']));
        const t = asArray(get(cur, 'supportedEthernetCard')).map((x) => text(x)).filter((x): x is NicType => (NIC_TYPES as readonly string[]).includes(x ?? ''));
        if (t.length) nicTypes = t;
      }
    } catch { /* mantém os tipos padrão */ }
    return { networks, datastores, isoFiles: [...new Set(isoFiles)].sort(), nicTypes };
  }

  async listDatastores(): Promise<Datastore[]> {
    return (await this.client.listObjects('Datastore', ['name'])).map((d) => ({ id: this.id(d.id), connectionId: this.conn.id, name: text(d.props['name']) ?? d.id }));
  }
  async listNetworks(): Promise<Network[]> {
    return (await this.client.listObjects('Network', ['name'])).map((n) => ({ id: this.id(n.id), connectionId: this.conn.id, name: text(n.props['name']) ?? n.id }));
  }

  async getMetrics(): Promise<Metric[]> {
    const timestamp = this.now().toISOString();
    const hosts = await this.client.listObjects('HostSystem', [
      'summary.hardware.cpuMhz', 'summary.hardware.numCpuCores', 'summary.hardware.memorySize',
      'summary.quickStats.overallCpuUsage', 'summary.quickStats.overallMemoryUsage']);
    const stores = await this.client.listObjects('Datastore', ['summary.capacity', 'summary.freeSpace']);
    const sum = (xs: Array<number | null>) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
    const out: Metric[] = [];
    const cpuTotal = sum(hosts.map((h) => { const a = num(h.props['summary.hardware.cpuMhz']); const b = num(h.props['summary.hardware.numCpuCores']); return a !== null && b !== null ? a * b : null; }));
    if (cpuTotal > 0) out.push({ name: 'cpu', used: sum(hosts.map((h) => num(h.props['summary.quickStats.overallCpuUsage']))), total: cpuTotal, unit: 'MHz', timestamp, source: 'esxi:quickStats', estimated: false });
    const memTotal = sum(hosts.map((h) => num(h.props['summary.hardware.memorySize']))) / MIB;
    if (memTotal > 0) out.push({ name: 'memory', used: sum(hosts.map((h) => num(h.props['summary.quickStats.overallMemoryUsage']))), total: Math.round(memTotal), unit: 'MiB', timestamp, source: 'esxi:quickStats', estimated: false });
    const cap = sum(stores.map((s) => num(s.props['summary.capacity'])));
    if (cap > 0) out.push({ name: 'storage', used: Math.round((cap - sum(stores.map((s) => num(s.props['summary.freeSpace'])))) / GIB), total: Math.round(cap / GIB), unit: 'GiB', timestamp, source: 'esxi:datastore.summary', estimated: false });
    return out;
  }

  async getTask(taskId: string): Promise<Task> {
    // Diferentemente dos IDs comuns de VM, uma tarefa do ESXi direto pode exceder 64 caracteres.
    const id = taskId.startsWith(this.conn.id + ':') ? taskId.slice(this.conn.id.length + 1) : taskId;
    if (!isMoRef(id)) throw new ValidationError('Identificador de tarefa inválido.');
    const o = await this.client.getObject('Task', id, ['info.state', 'info.error', 'info.descriptionId']);
    if (!o) throw new NotFoundError('Tarefa não encontrada no ESXi.');
    const state = TASK_STATE[text(o.props['info.state']) ?? ''] ?? 'running';
    const msg = text(deepFind(o.props['info.error'], 'localizedMessage'));
    return {
      id, resource: this.conn.host, action: text(o.props['info.descriptionId']) ?? 'task', state,
      ...(msg ? { message: msg } : {}), startedAt: this.now().toISOString(),
      ...(state === 'succeeded' || state === 'failed' ? { finishedAt: this.now().toISOString() } : {}),
    };
  }

  private async waitTask(taskId: string): Promise<Task> {
    const deadline = Date.now() + (this.o.taskTimeoutMs ?? 30000);
    for (;;) {
      const t = await this.getTask(taskId);
      if (t.state === 'succeeded' || t.state === 'failed' || t.state === 'cancelled') return t;
      if (Date.now() >= deadline) return t;
      await new Promise((r) => setTimeout(r, this.o.pollIntervalMs ?? 1000));
    }
  }
  private async runTask(method: string, type: string, id: string, args = ''): Promise<Task> {
    const r = await this.client.call(method, type, id, args);
    const taskId = str(r, 'returnval');
    if (!taskId) throw new ValidationError('O ESXi não devolveu a tarefa da operação.');
    return this.waitTask(taskId);
  }

  /** Native ESXi inventory removal vs permanent destruction; never delete datastore paths manually. */
  async removeVirtualMachine(vmId: string, mode: 'unregister' | 'destroy'): Promise<{state: Task['state'];message?:string;id?:string}> {
    this.assertWritable('Remover máquina virtual');
    if (mode !== 'unregister' && mode !== 'destroy') throw new ValidationError('Modo de remoção inválido.');
    const id=this.moid(vmId);
    const vm=await this.client.getObject('VirtualMachine',id,['runtime.powerState','config.template']);
    if(!vm)throw new NotFoundError('Máquina virtual não encontrada no ESXi.');
    if(text(vm.props['config.template'])==='true'||text(vm.props['runtime.powerState'])!=='poweredOff')
      throw new ValidationError('Desligue a VM antes de removê-la do inventário ou do disco.');
    if(mode==='destroy')return this.runTask('Destroy_Task','VirtualMachine',id);
    await this.client.call('UnregisterVM','VirtualMachine',id);
    return {state:'succeeded',message:'VM removida do inventário. Os arquivos foram preservados no datastore.'};
  }

  async executePowerAction(vmId: string, action: PowerAction): Promise<Task> {
    this.assertWritable('Operação de energia');
    const id = this.moid(vmId);
    switch (action) {
      case 'power_on': return this.runTask('PowerOnVM_Task', 'VirtualMachine', id);
      case 'power_off_forced': return this.runTask('PowerOffVM_Task', 'VirtualMachine', id);
      case 'suspend': return this.runTask('SuspendVM_Task', 'VirtualMachine', id);
      case 'shutdown_guest':
      case 'reboot': {
        await this.client.call(action === 'reboot' ? 'RebootGuest' : 'ShutdownGuest', 'VirtualMachine', id);
        return {
          id: `guest-${Date.now()}`, resource: vmId, action, state: 'succeeded', startedAt: this.now().toISOString(), finishedAt: this.now().toISOString(),
          message: 'Comando aceito pelo ESXi. O desligamento/reinício depende do VMware Tools no sistema convidado.',
        };
      }
    }
  }

  async listSnapshots(vmId: string): Promise<Snapshot[]> {
    const id = this.moid(vmId);
    const o = await this.client.getObject('VirtualMachine', id, ['snapshot.rootSnapshotList']);
    const out: Snapshot[] = [];
    const walk = (node: unknown, parent: string | null) => {
      if (!isObj(node)) return;
      const sid = str(node, 'snapshot');
      if (!sid) return;
      out.push({ id: sid, vmId, name: str(node, 'name') ?? sid, description: str(node, 'description') ?? '', createdAt: str(node, 'createTime') ?? '', parentId: parent });
      for (const child of asArray(get(node, 'childSnapshotList'))) walk(child, sid);
    };
    for (const root of asArray(get(o?.props['snapshot.rootSnapshotList'], 'VirtualMachineSnapshotTree'))) walk(root, null);
    return out;
  }
  async createSnapshot(vmId: string, name: string, description: string): Promise<Task> {
    this.assertWritable('Criação de snapshot');
    if (!name.trim() || name.length > 80) throw new ValidationError('Nome do snapshot deve ter de 1 a 80 caracteres.');
    return this.runTask('CreateSnapshot_Task', 'VirtualMachine', this.moid(vmId),
      `<name>${esc(name.trim())}</name><description>${esc(description)}</description><memory>false</memory><quiesce>false</quiesce>`);
  }
  async revertSnapshot(_vmId: string, snapshotId: string): Promise<Task> {
    this.assertWritable('Reversão de snapshot');
    return this.runTask('RevertToSnapshot_Task', 'VirtualMachineSnapshot', this.moid(snapshotId));
  }
  async deleteSnapshot(_vmId: string, snapshotId: string): Promise<Task> {
    this.assertWritable('Exclusão de snapshot');
    return this.runTask('RemoveSnapshot_Task', 'VirtualMachineSnapshot', this.moid(snapshotId), '<removeChildren>false</removeChildren>');
  }

  /** Pede ao ESXi um ticket WebMKS (credencial temporária: vive só em memória, nunca é gravado nem logado). */
  async openConsole(vmId: string): Promise<ConsoleDescriptor> {
    const r = await this.client.call('AcquireTicket', 'VirtualMachine', this.moid(vmId), '<ticketType>webmks</ticketType>');
    const ticket = str(get(r, 'returnval'), 'ticket');
    if (!ticket) return { kind: 'unsupported', reason: 'O ESXi não devolveu o ticket do console.' };
    return { kind: 'embedded-webmks', ticket, host: this.conn.host, port: this.conn.port };
  }
}
