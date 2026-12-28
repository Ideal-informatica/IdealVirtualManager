export const PLATFORMS = ['esxi', 'workstation', 'proxmox'] as const;
export type PlatformType = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<PlatformType, string> = {
  esxi: 'VMware ESXi',
  workstation: 'VMware Workstation',
  proxmox: 'Proxmox VE',
};

/** Portas padrão documentadas de cada interface de gerenciamento. */
export const DEFAULT_PORTS: Record<PlatformType, number> = {
  esxi: 443,
  workstation: 8697,
  proxmox: 8006,
};

export const CONNECTION_STATUSES = [
  'connecting',
  'connected',
  'disconnected',
  'error',
  'permission_denied',
  'certificate_pending',
  'version_untested',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** Conexão persistida. Nunca contém o segredo; apenas `secretRef`. */
export interface Connection {
  id: string;
  name: string;
  platform: PlatformType;
  host: string;
  port: number;
  /** Modo somente leitura é o padrão para novas conexões. */
  readOnly: boolean;
  enabled: boolean;
  /** Impressão digital SHA-256 do certificado aceito explicitamente para ESTA conexão. */
  tlsFingerprintSha256: string | null;
  secretRef: string | null;
  /** Usuário da conexão (ESXi/Proxmox). A senha/token fica no cofre. */
  username: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PowerState = 'on' | 'off' | 'suspended' | 'unknown';
export type WorkloadKind = 'vm-qemu' | 'vm-vmware' | 'container-lxc';

export interface Host {
  id: string;
  connectionId: string;
  name: string;
  platform: PlatformType;
}

export interface VirtualMachine {
  id: string;
  connectionId: string;
  hostId: string;
  name: string;
  platform: PlatformType;
  kind: WorkloadKind;
  powerState: PowerState;
  ipAddress: string | null;
  /** Ausente quando a plataforma ou o convidado não informa os dados. */
  provisionedBytes?: number | null; usedBytes?: number | null; memoryMiB?: number | null; dnsName?: string | null;
}

export interface Datastore { id: string; connectionId: string; name: string }
export interface Network { id: string; connectionId: string; name: string }

export interface Snapshot {
  id: string;
  vmId: string;
  name: string;
  description: string;
  createdAt: string;
  parentId: string | null;
}

export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface Task {
  id: string;
  resource: string;
  action: string;
  state: TaskState;
  message?: string;
  startedAt: string;
  finishedAt?: string;
}

/** Métrica sempre identifica fonte e instante; ausência nunca é estimada em silêncio. */
export interface Metric {
  name: 'cpu' | 'memory' | 'storage';
  used: number;
  total: number;
  unit: 'MHz' | 'MiB' | 'GiB';
  timestamp: string;
  source: string;
  estimated: boolean;
}

export interface VmDisk { label: string; sizeGiB: number; fileName: string }
export interface VmNic { label: string; macAddress: string; network: string; adapterType: string }

/** Detalhes de uma VM (equivalente à aba Resumo + Hardware do vSphere Client). Campo ausente = null. */
export interface VmDetails {
  id: string;
  name: string;
  powerState: PowerState;
  guestOs: string | null;
  toolsStatus: string | null;
  ipAddress: string | null;
  hostName: string | null;
  numCpu: number | null;
  coresPerSocket: number | null;
  memoryMiB: number | null;
  cpuUsageMhz: number | null;
  memoryUsageMiB: number | null;
  annotation: string;
  vmxPath: string | null;
  disks: VmDisk[];
  nics: VmNic[];
  guestId: string | null;
  hardwareVersion: string | null;
  memoryHotAddEnabled: boolean | null;
  cpuHotAddEnabled: boolean | null;
  cpuAllocation: ResourceAllocation | null;
  memoryAllocation: ResourceAllocation | null;
  /** Todos os dispositivos virtuais (para a lista "Hardware" da edição). */
  devices: VmDevice[];
  /** Copiar/colar entre o console e o PC habilitado na VM (isolation.tools.copy/paste). Exige reiniciar a VM ao mudar. */
  clipboardEnabled: boolean;
}

/** Alterações editáveis na Etapa 2.1. Somente os campos presentes são enviados ao host. */
export interface VmConfigChange {
  name?: string; guestId?: string; annotation?: string; numCpu?: number; coresPerSocket?: number; memoryMiB?: number;
  memoryHotAddEnabled?: boolean; cpuHotAddEnabled?: boolean; cpuAllocation?: ResourceAllocation; memoryAllocation?: ResourceAllocation;
  deviceChanges?: DeviceChange[];
  clipboardEnabled?: boolean;
}

export type DeviceKind = 'video' | 'vmci' | 'scsi' | 'cdrom' | 'disk' | 'floppy' | 'nic' | 'other';
export interface VmDevice {
  key: number; kind: DeviceKind; label: string; summary: string; hidden: boolean;
  controllerKey?: number | null; unitNumber?: number | null;
  /** NIC */ network?: string; adapterType?: string; macAddress?: string;
  /** NIC / CD / disquete */ connected?: boolean; startConnected?: boolean;
  /** disco */ sizeGiB?: number; fileName?: string; provisioning?: 'thin' | 'thick-lazy' | 'thick-eager';
  /** CD/DVD e disquete */ backing?: 'client' | 'iso' | 'other'; isoPath?: string;
  /** vídeo / SCSI */ videoRamKiB?: number; busNumber?: number; scsiType?: string;
}

export const NIC_TYPES = ['E1000', 'E1000e', 'Vmxnet2', 'Vmxnet3', 'PCNet32'] as const;
export type NicType = (typeof NIC_TYPES)[number];
export const SCSI_TYPES = [
  { id: 'lsilogic', label: 'LSI Logic Parallel' }, { id: 'lsilogicsas', label: 'LSI Logic SAS' },
  { id: 'pvscsi', label: 'VMware Paravirtual' }, { id: 'buslogic', label: 'BusLogic Parallel' },
] as const;
export type ScsiType = (typeof SCSI_TYPES)[number]['id'];

/** Mudanças de hardware (equivalente a Add/Remove/Edit do vSphere Client). */
export type DeviceChange =
  | { op: 'add-nic'; adapterType: NicType; network: string; startConnected: boolean }
  | { op: 'edit-nic'; key: number; network?: string; startConnected?: boolean }
  | { op: 'add-disk'; sizeGiB: number; datastore: string; provisioning: 'thin' | 'thick-lazy' | 'thick-eager' }
  | { op: 'extend-disk'; key: number; sizeGiB: number }
  | { op: 'remove-disk'; key: number; deleteFiles: boolean }
  | { op: 'add-cdrom'; mode: 'client' | 'iso'; isoPath?: string; startConnected: boolean }
  | { op: 'edit-cdrom'; key: number; mode: 'client' | 'iso'; isoPath?: string; startConnected: boolean }
  | { op: 'add-floppy' }
  | { op: 'add-scsi'; scsiType: ScsiType }
  | { op: 'edit-video'; videoRamKiB: number }
  | { op: 'remove-device'; key: number };

export interface DatastoreOption { name: string; freeGiB: number; capacityGiB: number }
/** Listas que o host oferece para montar os dispositivos por clique. */
export interface VmDeviceOptions {
  networks: string[]; datastores: DatastoreOption[]; isoFiles: string[]; nicTypes: NicType[];
}

export type SharesLevel = 'low' | 'normal' | 'high' | 'custom';
/** Reserva (MHz/MiB), limite (-1 = ilimitado) e shares, como na aba Resources do vSphere Client. */
export interface ResourceAllocation { reservation: number; limit: number; sharesLevel: SharesLevel; shares: number }

export interface GuestOsOption { id: string; family: string; fullName: string }

/** Opções que o PRÓPRIO host oferece para esta VM (o usuário escolhe por clique, não digita). */
export interface VmEditOptions {
  /** false => o host não respondeu e foram usados limites padrão. */
  fromServer: boolean;
  guestOsList: GuestOsOption[];
  memory: { minMiB: number; maxMiB: number; recommendedMiB: number | null; hostPhysicalMiB: number | null };
  cpu: { validCounts: number[]; maxCoresPerSocket: number };
  supportsCpuHotAdd: boolean | null;
  supportsMemoryHotAdd: boolean | null;
}

/** Perfil de acesso SSH. A senha/chave e a passphrase ficam no cofre (`secretRef`/`passphraseRef`). */
export interface SshProfile {
  id: string; name: string; host: string; port: number; username: string;
  authType: 'password' | 'key';
  secretRef: string | null; passphraseRef: string | null;
  /** SHA256:... da chave do host aceita explicitamente pelo usuário */
  hostKeySha256: string | null;
  createdAt: string; updatedAt: string;
}
