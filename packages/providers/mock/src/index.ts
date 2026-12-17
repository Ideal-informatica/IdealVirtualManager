import {
  NotImplementedError,
  NotFoundError,
  buildCapabilityMatrix,
  supported,
  type CapabilityMatrix,
  type Connection,
  type ConnectivityResult,
  type ConsoleDescriptor,
  type Datastore,
  type Host,
  type Metric,
  type Network,
  type PlatformType,
  type PowerAction,
  type PowerState,
  type Provider,
  type ProviderVersionInfo,
  type Snapshot,
  type Task,
  type VirtualMachine,
  type VmConfigChange,
  type VmDetails,
  type VmDeviceOptions,
  type VmEditOptions,
  type WorkloadKind,
} from '@ivm/core';

interface FixtureVm { local: string; name: string; kind: WorkloadKind; power: PowerState; ip: string | null }
interface FixtureHost { local: string; name: string; vms: FixtureVm[] }

/** Dados 100% fictícios. Nenhum host real é contatado. */
const FIXTURES: Record<PlatformType, FixtureHost[]> = {
  esxi: [{
    local: 'host-1', name: 'esxi-lab-01',
    vms: [
      { local: 'vm-101', name: 'lab-dc01', kind: 'vm-vmware', power: 'on', ip: '192.0.2.11' },
      { local: 'vm-102', name: 'lab-arquivos', kind: 'vm-vmware', power: 'on', ip: '192.0.2.12' },
      { local: 'vm-103', name: 'lab-teste', kind: 'vm-vmware', power: 'off', ip: null },
    ],
  }],
  workstation: [{
    local: 'host-1', name: 'estacao-local',
    vms: [
      { local: 'vm-201', name: 'win11-dev', kind: 'vm-vmware', power: 'suspended', ip: null },
      { local: 'vm-202', name: 'ubuntu-build', kind: 'vm-vmware', power: 'on', ip: '192.0.2.31' },
    ],
  }],
  proxmox: [{
    local: 'node-1', name: 'pve-lab',
    vms: [
      { local: 'qemu-301', name: 'pf-firewall', kind: 'vm-qemu', power: 'on', ip: '192.0.2.21' },
      { local: 'qemu-302', name: 'zabbix', kind: 'vm-qemu', power: 'off', ip: null },
      { local: 'lxc-401', name: 'dns-interno', kind: 'container-lxc', power: 'on', ip: '192.0.2.22' },
    ],
  }],
};

const VERSION: Record<PlatformType, ProviderVersionInfo> = {
  esxi: { product: 'VMware ESXi (simulado)', version: '6.5', apiVersion: '6.5', tested: false },
  workstation: { product: 'VMware Workstation Pro (simulado)', version: '17', tested: false },
  proxmox: { product: 'Proxmox VE (simulado)', version: 'n/d', tested: false },
};

export class SimulatedProvider implements Provider {
  readonly platform: PlatformType;
  readonly simulated = true;
  private readonly connectionId: string;

  constructor(connection: Pick<Connection, 'id' | 'platform'>, private readonly now: () => Date = () => new Date()) {
    this.platform = connection.platform;
    this.connectionId = connection.id;
  }

  private id(local: string) { return `${this.connectionId}:${local}`; }
  private notImplemented(what: string): never {
    throw new NotImplementedError(`${what} ainda não foi implementado (Etapa 1 usa apenas dados simulados).`);
  }

  async connect() { /* sem rede */ }
  async validateCredentials() { /* sem rede */ }
  async disconnect() { /* sem rede */ }

  async testConnectivity(): Promise<ConnectivityResult> {
    return { ok: true, latencyMs: 0, simulated: true, message: 'Conexão simulada: nenhum host real foi contatado.' };
  }
  async getVersionInfo() { return VERSION[this.platform]; }

  async getCapabilities(): Promise<CapabilityMatrix> {
    return buildCapabilityMatrix({ inventory: supported() });
  }

  async listHosts(): Promise<Host[]> {
    return FIXTURES[this.platform].map((h) => ({
      id: this.id(h.local), connectionId: this.connectionId, name: h.name, platform: this.platform,
    }));
  }

  async listVirtualMachines(): Promise<VirtualMachine[]> {
    return FIXTURES[this.platform].flatMap((h) => h.vms.map((v) => ({
      id: this.id(v.local), connectionId: this.connectionId, hostId: this.id(h.local), name: v.name,
      platform: this.platform, kind: v.kind, powerState: v.power, ipAddress: v.ip,
    })));
  }

  async listDatastores(): Promise<Datastore[]> { return []; }
  async listNetworks(): Promise<Network[]> { return []; }

  async getVirtualMachine(vmId: string): Promise<VirtualMachine> {
    const vm = (await this.listVirtualMachines()).find((v) => v.id === vmId);
    if (!vm) throw new NotFoundError('Máquina virtual não encontrada.');
    return vm;
  }
  async getPowerState(vmId: string) { return (await this.getVirtualMachine(vmId)).powerState; }
  async getVirtualMachineDetails(vmId: string): Promise<VmDetails> {
    const vm = await this.getVirtualMachine(vmId);
    return {
      id: vm.id, name: vm.name, powerState: vm.powerState, guestOs: null, toolsStatus: null, ipAddress: vm.ipAddress, hostName: null,
      numCpu: null, coresPerSocket: null, memoryMiB: null, cpuUsageMhz: null, memoryUsageMiB: null, annotation: '', vmxPath: null, disks: [], nics: [],
      guestId: null, hardwareVersion: null, memoryHotAddEnabled: null, cpuHotAddEnabled: null, cpuAllocation: null, memoryAllocation: null, devices: [], clipboardEnabled: false,
    };
  }
  async getVmDeviceOptions(_vmId: string): Promise<VmDeviceOptions> { return this.notImplemented('Opções de dispositivos'); }
  async getVmEditOptions(_vmId: string): Promise<VmEditOptions> { return this.notImplemented('Opções de edição'); }
  async reconfigureVirtualMachine(_vmId: string, _change: VmConfigChange): Promise<Task> { return this.notImplemented('Edição de VM'); }

  async getMetrics(): Promise<Metric[]> {
    const timestamp = this.now().toISOString();
    return [
      { name: 'cpu', used: 3200, total: 16000, unit: 'MHz', timestamp, source: 'simulado', estimated: false },
      { name: 'memory', used: 12288, total: 32768, unit: 'MiB', timestamp, source: 'simulado', estimated: false },
      { name: 'storage', used: 410, total: 1024, unit: 'GiB', timestamp, source: 'simulado', estimated: false },
    ];
  }

  async executePowerAction(_vmId: string, _action: PowerAction): Promise<Task> { return this.notImplemented('Operação de energia'); }
  async listSnapshots(_vmId: string): Promise<Snapshot[]> { return this.notImplemented('Listagem de snapshots'); }
  async createSnapshot(): Promise<Task> { return this.notImplemented('Criação de snapshot'); }
  async revertSnapshot(): Promise<Task> { return this.notImplemented('Reversão de snapshot'); }
  async deleteSnapshot(): Promise<Task> { return this.notImplemented('Exclusão de snapshot'); }
  async openConsole(_vmId: string): Promise<ConsoleDescriptor> {
    return { kind: 'unsupported', reason: 'Console ainda não implementado nesta etapa.' };
  }
  async getTask(_taskId: string): Promise<Task> { return this.notImplemented('Consulta de tarefas'); }
}
