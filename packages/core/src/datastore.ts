/** Datastore paths are relative to the root of a selection, never local OS paths. */
export interface EsxiDatastore {
  id: string; name: string; capacity: number | null; freeSpace: number | null; accessible: boolean;
  /** Additional potential consumption (thin growth/swap), null if unavailable. */
  uncommitted?: number | null;
}
export interface DatastoreEntry {
  name: string; path: string; kind: 'directory' | 'file'; size: number | null; modifiedAt: string | null;
}
export type VmPackageFormat = 'vmx' | 'ovf' | 'ova';
export interface VmPackageInfo {
  name: string; format: VmPackageFormat; networks: string[];
}
export interface EsxiDeploymentOptions {
  datastoreId: string; name: string; provisioning: 'thin' | 'thick';
  networks: { source: string; networkId: string }[];
  /** Ignore ISO-backed CD/DVD devices in the temporary OVF import descriptor. */
  ignoreIso?: boolean;
}
export interface EsxiDeploymentResult { message: string; warnings: string[]; cancelled?: boolean }
export interface DatastoreProgress { phase: string; item: string; transferred: number; total: number | null;
  /** Direction of the measured payload relative to the computer running IVM. */
  transferDirection?: 'upload' | 'download';
  bytesPerSecond?: number; remainingSeconds?: number; finalizing?: boolean; /** Native NFC preparation percent, null if the host does not report it. */ initializationProgress?: number | null }

/** Real HostSystem properties; missing values are null, never invented. */
export interface EsxiHostInfo {
  product: string; version: string; build: string; apiVersion: string;
  observedAt: string;
  hosts: { id: string; name: string; vendor: string|null; model: string|null; cpuModel: string|null;
    cpuPackages: number|null; cpuCores: number|null; cpuThreads: number|null; cpuMhz: number|null; cpuUsedMhz: number|null;
    memoryBytes: number|null; memoryUsedMiB: number|null; bootTime: string|null; maintenance: boolean|null; connectionState: string|null }[];
  storage: { capacity: number; freeSpace: number }|null;
}

export interface EsxiHostMetrics {
  observedAt: string;
  hosts: Pick<EsxiHostInfo['hosts'][number], 'id' | 'cpuUsedMhz' | 'memoryUsedMiB' | 'bootTime' | 'connectionState'>[];
}

/** IVM-initiated operations. An unknown result is not a confirmed failure/success. */
export interface EsxiTaskEntry {
  id: string;
  connectionId: string;
  action: string;
  target: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  startedAt: string;
  finishedAt?: string;
  remoteId?: string;
  progress?: DatastoreProgress;
  log: { at: string; message: string }[];
}


/** Recent native TaskManager entries, including tasks started outside the IVM. */
export interface EsxiServerTask {
  id: string; descriptionId: string; target: string | null; user: string | null;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  queueTime: string | null; startedAt: string | null; finishedAt: string | null;
  progress: number | null; message: string | null;
}
export interface EsxiServerTasks { observedAt: string; tasks: EsxiServerTask[] }
