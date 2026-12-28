import type { DatastoreEntry, DatastoreProgress, EsxiDatastore, EsxiHostInfo, EsxiHostMetrics, EsxiTaskEntry, EsxiServerTasks, EsxiDeploymentOptions, EsxiDeploymentResult, VmPackageInfo, Network, CapabilityMatrix, ConnectionStatus, Metric, PlatformType, PowerAction, PowerState, TaskState, VmConfigChange, VmDetails, VmDeviceOptions, VmEditOptions, WorkloadKind } from '@ivm/core';

/** Canais IPC permitidos (lista fechada; o preload só expõe estes). */
export const IPC_CHANNELS = {
  connectionsList: 'ivm:connections:list',
  connectionsCreate: 'ivm:connections:create',
  connectionsUpdate: 'ivm:connections:update',
  connectionsDelete: 'ivm:connections:delete',
  connectionsTest: 'ivm:connections:test',
  inventoryGet: 'ivm:inventory:get',
  dashboardGet: 'ivm:dashboard:get',
  certificateProbe: 'ivm:certificate:probe',
  certificateTrust: 'ivm:certificate:trust',
  vmPower: 'ivm:vm:power',
  vmRemove: 'ivm:vm:remove',
  esxiDatastore: 'ivm:esxi:datastore',
  esxiDatastoreWindowOpen: 'ivm:esxi:datastore:window:open',
  esxiDatastoreWindowContext: 'ivm:esxi:datastore:window:context',
  snapshotsList: 'ivm:snapshots:list',
  snapshotsCreate: 'ivm:snapshots:create',
  snapshotsRevert: 'ivm:snapshots:revert',
  snapshotsDelete: 'ivm:snapshots:delete',
  vmDetails: 'ivm:vm:details',
  vmEdit: 'ivm:vm:edit',
  vmEditOptions: 'ivm:vm:editOptions',
  vmDeviceOptions: 'ivm:vm:deviceOptions',
  consoleOpen: 'ivm:console:open',
  consoleGuestClipboard: 'ivm:console:guestClipboard',
  consoleWindowOpen: 'ivm:console:window:open',
  consoleWindowContext: 'ivm:console:window:context',
  consoleWindowSelect: 'ivm:console:window:select',
  consoleWindowClose: 'ivm:console:window:close',
  consoleWindowDetach: 'ivm:console:window:detach',
  consoleFullscreen: 'ivm:console:fullscreen',
  sshAvailability: 'ivm:ssh:availability',
  docker: 'ivm:docker:request',
  dockerFilesOpen: 'ivm:docker:files:open',
  sshProfilesList: 'ivm:ssh:list',
  sshProfileCreate: 'ivm:ssh:create',
  sshProfileUpdate: 'ivm:ssh:update',
  sshProfileDelete: 'ivm:ssh:delete',
  sshHostKeyProbe: 'ivm:ssh:probe',
  sshHostKeyTrust: 'ivm:ssh:trust',
  sshOpen: 'ivm:ssh:open',
  sshMonitor: 'ivm:ssh:monitor',
  sshSystemInfo: 'ivm:ssh:systemInfo',
  sshCredentialsList: 'ivm:ssh:credentials:list',
  sshCredentialCreate: 'ivm:ssh:credentials:create',
  sshCredentialUpdate: 'ivm:ssh:credentials:update',
  sshCredentialDelete: 'ivm:ssh:credentials:delete',
  sftpOpen: 'ivm:sftp:open',
  sftpList: 'ivm:sftp:list',
  sftpMkdir: 'ivm:sftp:mkdir',
  sftpRename: 'ivm:sftp:rename',
  sftpMove: 'ivm:sftp:move',
  sftpDelete: 'ivm:sftp:delete',
  sftpUpload: 'ivm:sftp:upload',
  sftpUploadDropped: 'ivm:sftp:uploadDropped',
  sftpOpenFile: 'ivm:sftp:openFile',
  sftpDragPrepare: 'ivm:sftp:dragPrepare',
  sftpImagePreview: 'ivm:sftp:imagePreview',
  sftpDownload: 'ivm:sftp:download',
  sftpDownloadMany: 'ivm:sftp:downloadMany',
  sftpClose: 'ivm:sftp:close',
  clipboardRead: 'ivm:clipboard:read',
  clipboardWrite: 'ivm:clipboard:write',
} as const;
/** Mensagens sem resposta (renderer → main) e eventos (main → renderer): listas fechadas, como os canais invoke. */
export const IPC_SEND = {
  consoleSend: 'ivm:console:send', consoleClose: 'ivm:console:close',
  sshWrite: 'ivm:ssh:write', sshResize: 'ivm:ssh:resize', sshClose: 'ivm:ssh:close',
  sftpDragOut: 'ivm:sftp:dragOut',
} as const;
export const IPC_EVENTS = { esxiInventoryChanged: 'ivm:esxi:inventory:changed', esxiDatastoreProgress: 'ivm:esxi:datastore:progress', consoleData: 'ivm:console:data', consoleState: 'ivm:console:state', consoleWindowChanged: 'ivm:console:window:changed', sshData: 'ivm:ssh:data', sshState: 'ivm:ssh:state', sftpProgress: 'ivm:sftp:progress', sftpDragError: 'ivm:sftp:dragError', sftpDragDone: 'ivm:sftp:dragDone' } as const;
export interface ConsoleOpenDTO { id: string; viewOnly: boolean; title: string }
export type ConsoleEvent = { id: string; type: 'data'; data: Uint8Array } | { id: string; type: 'closed'; reason: string };

export type SshAvailability = 'online' | 'offline' | 'unknown';
export type DockerList = 'containers' | 'images' | 'volumes' | 'networks' | 'services' | 'stacks';
export type DockerAction = 'start' | 'stop' | 'restart';
export type DockerManage = 'create' | 'edit' | 'remove' | 'readContainer' | 'deploy' | 'readProject' | 'loadProjectFile' | 'pull' | 'volume' | 'network' | 'readNetworks' | 'readNetworkMembers' | 'connectNetwork' | 'disconnectNetwork' | 'backupContainer' | 'backupHost' | 'backupService' | 'servicePower';
export interface DockerSpec {
  name: string; kind?: 'compose' | 'stack'; yaml?: string; revision?: string; managed?: boolean;
  importRequired?: boolean; sourceCandidates?: string[]; sourcePath?: string; sourceHash?: string;
  image?: string; restart?: string; ports?: string; volumes?: string; env?: string; network?: string;
  backupMode?: 'configuration' | 'data'; power?: 'start'|'stop'|'restart'; expectedReplicas?: number; desiredReplicas?: number;
  networkId?: string; networkTarget?: 'container' | 'service'; destination?: string; destinationType?: 'local' | 'remote';
}
export type DockerResourceAction = 'inspectContainer' | 'inspectService' | 'inspectImage' | 'inspectVolume' | 'inspectNetwork'
  | 'removeImage' | 'removeVolume' | 'removeNetwork';
export interface DockerRequest { profileId: string; action: DockerList | DockerAction | 'machineServices' | 'stackServices' | 'logs' | 'serviceLogs' | 'scale' | DockerManage | DockerResourceAction; spec?: DockerSpec; id?: string; replicas?: number }
export interface DockerResult { rows: string[][]; logs: string }
export interface SshProfileDTO {
  id: string; name: string; host: string; port: number; username: string; authType: 'password' | 'key';
  hasSecret: boolean; hasPassphrase: boolean; hostKeyStatus: 'pending' | 'trusted'; createdAt: string; updatedAt: string;
}
export interface CreateSshProfileRequest { name: string; host: string; port?: number; username: string; authType: 'password' | 'key'; secret?: string; passphrase?: string; credentialId?: string }
export interface UpdateSshProfileRequest { id: string; name?: string; host?: string; port?: number; username?: string; authType?: 'password' | 'key'; secret?: string; passphrase?: string; credentialId?: string }
export interface SshCredentialDTO { id: string; label: string; username: string; authType: 'password' | 'key'; hasPassphrase: boolean; updatedAt: string }
export interface CreateSshCredentialRequest { label: string; username: string; authType: 'password' | 'key'; secret: string; passphrase?: string }
export interface UpdateSshCredentialRequest { id: string; label?: string; username?: string; authType?: 'password' | 'key'; secret?: string; passphrase?: string }
export interface HostKeyProbeDTO { profileId: string; fingerprint: string; keyType: string; trust: 'pending' | 'trusted' | 'changed'; previousFingerprint: string | null }
export interface TrustHostKeyRequest { id: string; fingerprint: string }
export interface SshOpenRequest { profileId: string; cols: number; rows: number }
export interface SshOpenDTO { id: string; title: string }
export interface SshMonitorDTO {
  hostname: string | null;
  cpu: number | null; memory: { used: number; total: number } | null;
  down: number | null; up: number | null; nic: string | null;
  uptime: number; user: string | null; sessions: number | null;
  root: number | null; boot: number | null;
}
export interface SshSystemInfoDTO {
  hostname: string; operatingSystem: string; kernel: string; architecture: string; cpuModel: string;
  cpuCores: number | null; memoryTotalBytes: number | null; memoryAvailableBytes: number | null;
  rootTotalBytes: number | null; rootAvailableBytes: number | null; uptimeSeconds: number | null;
}
export type DockerStorageTarget =
  | { kind: 'container' | 'image'; id: string }
  | { kind: 'volume'; id: string; writable?: boolean; allowPull?: boolean }
  | { kind: 'containerMount' | 'serviceMount'; id: string; destination: string; writable?: boolean; allowPull?: boolean };
export interface SftpOpenRequest { profileId: string; containerId?: string; dockerStorage?: DockerStorageTarget }
export interface SftpOpenDTO { id: string; currentPath: string; server: string; readOnly?: boolean }
export interface SftpListRequest { sessionId: string; path: string }
export interface SftpEntryDTO { name: string; path: string; kind: 'directory' | 'file' | 'symlink' | 'other'; size: number; modifiedAt: string | null; permissions: string }
export interface SftpMkdirRequest { sessionId: string; path: string; name: string }
export interface SftpRenameRequest { sessionId: string; path: string; newName: string }
export interface SftpMoveRequest { sessionId: string; paths: string[]; destinationPath: string }
export interface SftpDeleteRequest { sessionId: string; path: string; kind: 'file' | 'directory' }
export interface SftpTransferRequest { sessionId: string; path: string; overwrite?: boolean }
export interface SftpDroppedFileDTO { name: string; size: number; type: string }
export interface SftpDroppedUploadRequest { sessionId: string; path: string; files: SftpDroppedFileDTO[] }
export interface SftpOpenFileRequest { sessionId: string; path: string }
export interface SftpOpenFileResultDTO { fileName: string; opened: boolean; editor?: boolean }
export const FILE_ICON_CHANNEL = 'ivm:file-icon';
export interface DockerFilesTarget { id: string; name: string; kind: 'container' | 'image' | 'service' | 'volume'; running?: boolean }
export interface DockerFilesOpenRequest { profileId: string; target: DockerFilesTarget }
export interface DockerFilesTabRequest { server: SshProfileDTO; target: DockerFilesTarget }
export const DOCKER_FILES_IPC = { ready: 'ivm:docker:files:ready', open: 'ivm:docker:files:tab' } as const;
export interface DockerFilesApi {
  subscribe(cb: (request: DockerFilesTabRequest) => void): () => void;
}
export const EDITOR_IPC = {
  ready: 'ivm:editor:ready', open: 'ivm:editor:open', action: 'ivm:editor:action', saved: 'ivm:editor:saved',
} as const;
export interface EditorDocument {
  id: string; server: string; sessionId: string; fileName: string; path: string;
  text: string; eol: 'LF' | 'CRLF'; bom: boolean; readOnly?: boolean;
}
export interface EditorApi {
  subscribe(cb: (document: EditorDocument) => void): () => void;
  save(id: string, text: string): Promise<string | null>;
  close(id: string): Promise<string | null>;
}
export interface SftpDragOutRequest { sessionId: string; paths: string[] }
export interface SftpDragPrepareRequest { sessionId: string; paths: string[] }
export interface SftpImagePreviewRequest { sessionId: string; path: string }
export interface SftpImagePreviewDTO { dataUrl: string }
export interface SftpDragErrorDTO { sessionId: string; message: string }
export interface SftpDownloadRequest { sessionId: string; path: string }
export interface SftpDownloadManyRequest { sessionId: string; paths: string[] }
export interface SftpTransferResultDTO { files: string[]; count: number }
export interface SftpProgressDTO { sessionId: string; direction: 'upload' | 'download'; fileName: string; transferredBytes: number; totalBytes: number; fileIndex: number; fileCount: number }
export type SshEvent = { id: string; type: 'data'; data: Uint8Array } | { id: string; type: 'closed'; reason: string };

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

/** Conexão como o renderer a vê: NUNCA contém segredo, apenas `hasSecret`. */
export interface ConnectionDTO {
  id: string;
  name: string;
  platform: PlatformType;
  host: string;
  port: number;
  username: string | null;
  readOnly: boolean;
  enabled: boolean;
  tlsStatus: 'pending' | 'trusted';
  hasSecret: boolean;
  status: ConnectionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConnectionRequest {
  name: string;
  platform: PlatformType;
  host: string;
  port: number;
  username?: string;
  readOnly?: boolean;
  /** Senha ou token. Atravessa o IPC uma única vez, em direção ao processo principal. */
  secret?: string;
}

export interface UpdateConnectionRequest {
  id: string;
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  readOnly?: boolean;
  enabled?: boolean;
  secret?: string;
}

export interface ConnectionTestResultDTO {
  connectionId: string;
  ok: boolean;
  latencyMs: number;
  message: string;
  status: ConnectionStatus;
  simulated: boolean;
}

export interface VmDTO {
  id: string; name: string; kind: WorkloadKind; powerState: PowerState; ipAddress: string | null;
  /** Ausente quando a plataforma ou o convidado não informa os dados. */
  provisionedBytes?: number | null; usedBytes?: number | null; memoryMiB?: number | null; dnsName?: string | null;
}
export interface HostNodeDTO { id: string; name: string; vms: VmDTO[] }
export interface ConnectionInventoryDTO {
  connection: ConnectionDTO;
  simulated: boolean;
  hosts: HostNodeDTO[];
  capabilities: CapabilityMatrix | null;
  error: string | null;
}
export interface InventoryDTO { simulated: boolean; generatedAt: string; connections: ConnectionInventoryDTO[] }

export interface DashboardDTO {
  simulated: boolean;
  generatedAt: string;
  connections: Array<{ id: string; name: string; platform: PlatformType; status: ConnectionStatus }>;
  vmCounts: { on: number; off: number; suspended: number; unknown: number; total: number };
  metrics: Metric[];
}

export interface CertificateProbeDTO {
  connectionId: string;
  fingerprintSha256: string;
  fingerprintSha1: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  selfSigned: boolean;
  trust: 'pending' | 'trusted' | 'changed';
  previousFingerprintSha256: string | null;
}
export interface TrustCertificateRequest { id: string; fingerprintSha256: string }

export interface VmRef { connectionId: string; vmId: string }
export type GuestClipboardRequest = VmRef & {sessionId:string} &
  ({action:'enable';username:string;password:string}|{action:'disable'|'copy'|'paste'});
export interface VmRemoveRequest extends VmRef { mode: 'unregister'|'destroy'; confirmed: boolean; acknowledgeDiskDeletion?: boolean }
export interface ConsoleWindowContext extends VmRef { vmName: string; powered: boolean; clipboardEnabled: boolean }
export interface ConsoleWorkspaceContext { tabs: ConsoleWindowContext[]; activeId: string; revision: number; detached?: boolean }
export interface PowerRequest extends VmRef { action: PowerAction; confirmed?: boolean }
export interface SnapshotDTO { id: string; name: string; description: string; createdAt: string; parentId: string | null }
export interface CreateSnapshotRequest extends VmRef { name: string; description?: string }
export interface SnapshotActionRequest extends VmRef { snapshotId: string; confirmed?: boolean }
export type VmDetailsDTO = VmDetails;
export type VmEditOptionsDTO = VmEditOptions;
export type VmDeviceOptionsDTO = VmDeviceOptions;
export interface EditVmRequest extends VmRef, VmConfigChange { confirmed?: boolean }
export interface OperationResultDTO { state: TaskState; message: string }

export type EsxiDatastoreRequest =
  | { connectionId:string; action:'stores'|'networks'|'selectLocal'|'recentLocal'|'hostInfo'|'hostMetrics'|'importStores'|'tasks'|'serverTasks' }
  | { connectionId:string; action:'selectRecent'|'removeRecent'; recentId:string }
  | { connectionId:string; action:'browse'|'inspectRemote'|'download'|'upload'; datastoreId:string; path:string; confirmed?:boolean }
  | { connectionId:string; action:'mkdir'; datastoreId:string; path:string; name:string; confirmed:true }
  | { connectionId:string; action:'deploy'; token:string; options:EsxiDeploymentOptions; confirmed:true }
  | { connectionId:string; action:'cancelDeploy'; token:string };
export interface EsxiPackageSelection extends VmPackageInfo { token:string; origin:'local'|'datastore'; datastoreId?:string; path?:string }
export interface EsxiRecentImport { id:string; name:string; path:string; selectedAt:string; importedAt?:string }
export type EsxiDatastoreResponse=EsxiServerTasks|EsxiHostInfo|EsxiHostMetrics|EsxiTaskEntry[]|EsxiRecentImport[]|EsxiDatastore[]|DatastoreEntry[]|Network[]|EsxiPackageSelection|EsxiDeploymentResult|null;
export interface EsxiDatastoreProgress extends DatastoreProgress { connectionId:string }
export interface EsxiDatastoreWindowRequest { connectionId: string; datastoreId: string }
export interface EsxiDatastoreWindowContext { connection: ConnectionDTO; datastore: EsxiDatastore; stores: EsxiDatastore[] }

export interface IvmApi {
  editor?: EditorApi;
  dockerFiles?: DockerFilesApi;
  openDockerFilesWindow?(request: DockerFilesOpenRequest): Promise<IpcResult<null>>;
  fileIcon?(extension: string): Promise<string | null>;
  onEditorSaved?(cb: (session: string, path: string) => void): () => void;
  esxiDatastore?(input:EsxiDatastoreRequest):Promise<IpcResult<EsxiDatastoreResponse>>;
  openEsxiDatastoreWindow?(input:EsxiDatastoreWindowRequest):Promise<IpcResult<null>>;
  getEsxiDatastoreWindowContext?():Promise<IpcResult<EsxiDatastoreWindowContext>>;
  onEsxiInventoryChanged?(cb:()=>void):()=>void;
  onEsxiDatastoreProgress?(cb:(progress:EsxiDatastoreProgress)=>void):()=>void;
  listConnections(): Promise<IpcResult<ConnectionDTO[]>>;
  createConnection(req: CreateConnectionRequest): Promise<IpcResult<ConnectionDTO>>;
  updateConnection(req: UpdateConnectionRequest): Promise<IpcResult<ConnectionDTO>>;
  deleteConnection(id: string): Promise<IpcResult<null>>;
  testConnection(id: string): Promise<IpcResult<ConnectionTestResultDTO>>;
  getInventory(): Promise<IpcResult<InventoryDTO>>;
  getDashboard(): Promise<IpcResult<DashboardDTO>>;
  probeCertificate(id: string): Promise<IpcResult<CertificateProbeDTO>>;
  trustCertificate(req: TrustCertificateRequest): Promise<IpcResult<ConnectionDTO>>;
  powerAction(req: PowerRequest): Promise<IpcResult<OperationResultDTO>>;
  getVmDetails(req: VmRef): Promise<IpcResult<VmDetailsDTO>>;
  getVmEditOptions(req: VmRef): Promise<IpcResult<VmEditOptionsDTO>>;
  getVmDeviceOptions(req: VmRef): Promise<IpcResult<VmDeviceOptionsDTO>>;
  removeVm?(req: VmRemoveRequest): Promise<IpcResult<OperationResultDTO>>;
  openConsoleWindow?(req: VmRef): Promise<IpcResult<null>>;
  getConsoleWindowContext?(): Promise<IpcResult<ConsoleWorkspaceContext>>;
  onConsoleWindowChanged?(cb: (state: ConsoleWorkspaceContext) => void): () => void;
  selectConsoleTab?(req: VmRef): Promise<IpcResult<null>>;
  closeConsoleTab?(req: VmRef): Promise<IpcResult<null>>;
  detachConsoleTab?(req: VmRef): Promise<IpcResult<null>>;
  setConsoleFullscreen?(enabled: boolean): Promise<IpcResult<null>>;
  openConsole(req: VmRef): Promise<IpcResult<ConsoleOpenDTO>>;
  guestClipboard?(req: GuestClipboardRequest): Promise<IpcResult<null>>;
  sendConsole(id: string, data: Uint8Array): void;
  closeConsole(id: string): void;
  onConsoleEvent(cb: (e: ConsoleEvent) => void): () => void;
  checkSshAvailability(profileId: string): Promise<IpcResult<SshAvailability>>;
  docker?(input: DockerRequest): Promise<IpcResult<DockerResult>>;
  listSshProfiles(): Promise<IpcResult<SshProfileDTO[]>>;
  createSshProfile(req: CreateSshProfileRequest): Promise<IpcResult<SshProfileDTO>>;
  updateSshProfile(req: UpdateSshProfileRequest): Promise<IpcResult<SshProfileDTO>>;
  deleteSshProfile(id: string): Promise<IpcResult<null>>;
  probeSshHostKey(id: string): Promise<IpcResult<HostKeyProbeDTO>>;
  trustSshHostKey(req: TrustHostKeyRequest): Promise<IpcResult<SshProfileDTO>>;
  openSsh(req: SshOpenRequest): Promise<IpcResult<SshOpenDTO>>;
  getSshMonitor(sessionId: string): Promise<IpcResult<SshMonitorDTO | null>>;
  getSshSystemInfo(profileId: string): Promise<IpcResult<SshSystemInfoDTO>>;
  listSshCredentials(): Promise<IpcResult<SshCredentialDTO[]>>;
  createSshCredential(req: CreateSshCredentialRequest): Promise<IpcResult<SshCredentialDTO>>;
  updateSshCredential(req: UpdateSshCredentialRequest): Promise<IpcResult<SshCredentialDTO>>;
  deleteSshCredential(id: string): Promise<IpcResult<null>>;
  openSftp(req: SftpOpenRequest): Promise<IpcResult<SftpOpenDTO>>;
  listSftp(req: SftpListRequest): Promise<IpcResult<SftpEntryDTO[]>>;
  mkdirSftp(req: SftpMkdirRequest): Promise<IpcResult<null>>;
  renameSftp(req: SftpRenameRequest): Promise<IpcResult<null>>;
  moveSftp(req: SftpMoveRequest): Promise<IpcResult<SftpTransferResultDTO>>;
  deleteSftp(req: SftpDeleteRequest): Promise<IpcResult<null>>;
  uploadSftp(req: SftpTransferRequest): Promise<IpcResult<SftpTransferResultDTO>>;
  uploadSftpDropped(req: SftpDroppedUploadRequest): Promise<IpcResult<SftpTransferResultDTO>>;
  openSftpFile(req: SftpOpenFileRequest): Promise<IpcResult<SftpOpenFileResultDTO>>;
  prepareSftpDrag(req: SftpDragPrepareRequest): Promise<IpcResult<{ count: number }>>;
  previewSftpImage(req: SftpImagePreviewRequest): Promise<IpcResult<SftpImagePreviewDTO>>;
  startSftpDrag(req: SftpDragOutRequest): void;
  onSftpDragError(cb: (error: SftpDragErrorDTO) => void): () => void;
  onSftpDragDone(cb: (sessionId: string) => void): () => void;
  downloadSftp(req: SftpDownloadRequest): Promise<IpcResult<SftpTransferResultDTO>>;
  downloadSftpMany(req: SftpDownloadManyRequest): Promise<IpcResult<SftpTransferResultDTO>>;
  closeSftp(sessionId: string): Promise<IpcResult<null>>;
  onSftpProgress(cb: (progress: SftpProgressDTO) => void): () => void;
  writeSsh(id: string, data: string | Uint8Array): void;
  resizeSsh(id: string, cols: number, rows: number): void;
  closeSsh(id: string): void;
  onSshEvent(cb: (e: SshEvent) => void): () => void;
  readClipboard(): Promise<IpcResult<string>>;
  writeClipboard(text: string): Promise<IpcResult<null>>;
  editVm(req: EditVmRequest): Promise<IpcResult<OperationResultDTO>>;
  listSnapshots(req: VmRef): Promise<IpcResult<SnapshotDTO[]>>;
  createSnapshot(req: CreateSnapshotRequest): Promise<IpcResult<OperationResultDTO>>;
  revertSnapshot(req: SnapshotActionRequest): Promise<IpcResult<OperationResultDTO>>;
  deleteSnapshot(req: SnapshotActionRequest): Promise<IpcResult<OperationResultDTO>>;
}
