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
export interface EsxiDeploymentResult { message: string; warnings: string[] }
export interface DatastoreProgress { phase: string; item: string; transferred: number; total: number | null }
