export const CAPABILITY_NAMES = [
  'inventory',
  'powerOn',
  'shutdownGuest',
  'powerOffForced',
  'reboot',
  'suspend',
  'snapshotList',
  'snapshotCreate',
  'snapshotRevert',
  'snapshotDelete',
  'console',
  'editVm',
] as const;

export type CapabilityName = (typeof CAPABILITY_NAMES)[number];

/** Estado explícito de uma capacidade: nunca há "sucesso falso". */
export type CapabilityState =
  | { status: 'supported' }
  | { status: 'unsupported'; reason: string }
  | { status: 'version_limited'; reason: string }
  | { status: 'permission_required'; reason: string }
  | { status: 'not_implemented' };

export type CapabilityMatrix = Record<CapabilityName, CapabilityState>;

export const supported = (): CapabilityState => ({ status: 'supported' });
export const unsupported = (reason: string): CapabilityState => ({ status: 'unsupported', reason });
export const versionLimited = (reason: string): CapabilityState => ({ status: 'version_limited', reason });
export const permissionRequired = (reason: string): CapabilityState => ({ status: 'permission_required', reason });
export const notImplemented = (): CapabilityState => ({ status: 'not_implemented' });

export function isUsable(state: CapabilityState): boolean {
  return state.status === 'supported';
}

export function buildCapabilityMatrix(overrides: Partial<CapabilityMatrix> = {}): CapabilityMatrix {
  const matrix = {} as CapabilityMatrix;
  for (const name of CAPABILITY_NAMES) {
    matrix[name] = overrides[name] ?? notImplemented();
  }
  return matrix;
}
