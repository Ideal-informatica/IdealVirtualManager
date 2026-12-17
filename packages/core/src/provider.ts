import type { CapabilityMatrix } from './capabilities';
import type { Datastore, Host, Metric, Network, PowerState, Snapshot, Task, VirtualMachine, PlatformType, VmConfigChange, VmDetails, VmDeviceOptions, VmEditOptions } from './entities';

export const POWER_ACTIONS = ['power_on', 'shutdown_guest', 'power_off_forced', 'reboot', 'suspend'] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

/** Resultado do módulo de console. Tickets são credenciais temporárias: jamais persistir ou logar. */
export type ConsoleDescriptor =
  | { kind: 'embedded-webmks'; ticket: string; host: string; port: number }
  | { kind: 'embedded-novnc'; ticket: string; host: string; port: number }
  | { kind: 'external-vmrc'; command: string }
  | { kind: 'local-workstation'; vmxPath: string }
  | { kind: 'unsupported'; reason: string; fallbackUrl?: string };

export interface ProviderVersionInfo {
  product: string;
  version: string;
  apiVersion?: string;
  /** false => "versão não testada" na UI. */
  tested: boolean;
}

export interface ConnectivityResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  /** true quando nenhum host real foi contatado. */
  simulated: boolean;
}

export interface Provider {
  readonly platform: PlatformType;
  /** true quando os dados são fictícios (nenhum host real contatado). */
  readonly simulated?: boolean;

  connect(): Promise<void>;
  validateCredentials(): Promise<void>;
  disconnect(): Promise<void>;
  testConnectivity(): Promise<ConnectivityResult>;

  getVersionInfo(): Promise<ProviderVersionInfo>;
  getCapabilities(): Promise<CapabilityMatrix>;

  listHosts(): Promise<Host[]>;
  listVirtualMachines(): Promise<VirtualMachine[]>;
  listDatastores(): Promise<Datastore[]>;
  listNetworks(): Promise<Network[]>;
  getVirtualMachine(vmId: string): Promise<VirtualMachine>;
  getVirtualMachineDetails(vmId: string): Promise<VmDetails>;
  getVmEditOptions(vmId: string): Promise<VmEditOptions>;
  getVmDeviceOptions(vmId: string): Promise<VmDeviceOptions>;
  reconfigureVirtualMachine(vmId: string, change: VmConfigChange): Promise<Task>;
  getPowerState(vmId: string): Promise<PowerState>;
  getMetrics(): Promise<Metric[]>;

  executePowerAction(vmId: string, action: PowerAction): Promise<Task>;

  listSnapshots(vmId: string): Promise<Snapshot[]>;
  createSnapshot(vmId: string, name: string, description: string): Promise<Task>;
  revertSnapshot(vmId: string, snapshotId: string): Promise<Task>;
  deleteSnapshot(vmId: string, snapshotId: string): Promise<Task>;

  openConsole(vmId: string): Promise<ConsoleDescriptor>;
  getTask(taskId: string): Promise<Task>;
}
