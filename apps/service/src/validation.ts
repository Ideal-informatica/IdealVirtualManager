import { DEFAULT_PORTS, NIC_TYPES, PLATFORMS, SCSI_TYPES, ValidationError, type DeviceChange, type NicType, type PlatformType, type ResourceAllocation, type ScsiType, type VmConfigChange } from '@ivm/core';
import type { CreateConnectionRequest, UpdateConnectionRequest } from '@ivm/shared';
import { validateDestination } from '@ivm/security';

const MAX_SECRET = 4096;

function obj(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ValidationError('Requisição inválida.');
  }
  return input as Record<string, unknown>;
}

export function parseName(v: unknown): string {
  if (typeof v !== 'string') throw new ValidationError('Nome é obrigatório.');
  const name = v.trim();
  if (name.length < 1 || name.length > 80) throw new ValidationError('O nome deve ter entre 1 e 80 caracteres.');
  if ([...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) throw new ValidationError('O nome contém caracteres de controle.');
  return name;
}

export function parsePlatform(v: unknown): PlatformType {
  if (typeof v !== 'string' || !(PLATFORMS as readonly string[]).includes(v)) {
    throw new ValidationError('Plataforma inválida.');
  }
  return v as PlatformType;
}

export function parseSecret(v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || v.length > MAX_SECRET) throw new ValidationError('Credencial inválida.');
  return v;
}

function parseBool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') throw new ValidationError(`Campo inválido: ${field}.`);
  return v;
}

export function parseCreate(input: unknown): Required<Pick<CreateConnectionRequest, 'name' | 'platform' | 'host' | 'port' | 'readOnly'>> & { secret?: string; username?: string } {
  const o = obj(input);
  const platform = parsePlatform(o['platform']);
  const dest = validateDestination(o['host'], o['port'] ?? DEFAULT_PORTS[platform]);
  const secret = parseSecret(o['secret']);
  const username = parseUsername(o['username']);
  if (platform === 'esxi' && username === undefined) throw new ValidationError('Informe o usuário do ESXi (por exemplo, root).');
  return {
    name: parseName(o['name']), platform, host: dest.host, port: dest.port,
    ...(username !== undefined ? { username } : {}),
    readOnly: o['readOnly'] === undefined ? true : parseBool(o['readOnly'], 'readOnly'),
    ...(secret !== undefined ? { secret } : {}),
  };
}

export function parseUpdate(input: unknown): UpdateConnectionRequest {
  const o = obj(input);
  if (typeof o['id'] !== 'string' || o['id'].length === 0) throw new ValidationError('Identificador inválido.');
  const out: UpdateConnectionRequest = { id: o['id'] };
  if (o['name'] !== undefined) out.name = parseName(o['name']);
  if (o['host'] !== undefined || o['port'] !== undefined) {
    // host e porta são validados juntos; o serviço completa o que faltar com o valor atual.
    if (o['host'] !== undefined) out.host = String(o['host']);
    if (o['port'] !== undefined) out.port = o['port'] as number;
  }
  const username = parseUsername(o['username']);
  if (username !== undefined) out.username = username;
  if (o['readOnly'] !== undefined) out.readOnly = parseBool(o['readOnly'], 'readOnly');
  if (o['enabled'] !== undefined) out.enabled = parseBool(o['enabled'], 'enabled');
  const secret = parseSecret(o['secret']);
  if (secret !== undefined) out.secret = secret;
  return out;
}

export function parseId(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 128) throw new ValidationError('Identificador inválido.');
  return input;
}

const optText = (v: unknown, field: string, max: number): string | undefined => {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || v.trim().length > max) throw new ValidationError(`Campo inválido: ${field}.`);
  const t = v.trim();
  if ([...t].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) throw new ValidationError(`Campo inválido: ${field}.`);
  return t;
};
export const parseUsername = (v: unknown) => optText(v, 'usuário', 128);

export function parseTrust(input: unknown): { id: string; fingerprintSha256: string } {
  const o = obj(input);
  if (typeof o['fingerprintSha256'] !== 'string') throw new ValidationError('Impressão digital é obrigatória.');
  return { id: parseId(o['id']), fingerprintSha256: o['fingerprintSha256'] };
}

const POWER = ['power_on', 'shutdown_guest', 'power_off_forced', 'reboot', 'suspend'] as const;
export type PowerActionName = (typeof POWER)[number];

export function parseVmRef(input: unknown): { connectionId: string; vmId: string; o: Record<string, unknown> } {
  const o = obj(input);
  return { connectionId: parseId(o['connectionId']), vmId: parseId(o['vmId']), o };
}
export function parsePower(input: unknown) {
  const { connectionId, vmId, o } = parseVmRef(input);
  if (typeof o['action'] !== 'string' || !(POWER as readonly string[]).includes(o['action'])) throw new ValidationError('Ação de energia inválida.');
  return { connectionId, vmId, action: o['action'] as PowerActionName, confirmed: o['confirmed'] === true };
}
export function parseCreateSnapshot(input: unknown) {
  const { connectionId, vmId, o } = parseVmRef(input);
  const name = parseName(o['name']);
  const description = optText(o['description'], 'descrição', 500) ?? '';
  return { connectionId, vmId, name, description };
}
export function parseSnapshotAction(input: unknown) {
  const { connectionId, vmId, o } = parseVmRef(input);
  return { connectionId, vmId, snapshotId: parseId(o['snapshotId']), confirmed: o['confirmed'] === true };
}

const LEVELS = ['low', 'normal', 'high', 'custom'] as const;
function parseAlloc(v: unknown, what: string): ResourceAllocation {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ValidationError(`Recursos de ${what} inválidos.`);
  const o = v as Record<string, unknown>;
  const int = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) ? x : NaN);
  const reservation = int(o['reservation']); const limit = int(o['limit']); const shares = int(o['shares']);
  if (!(reservation >= 0) || !(limit === -1 || limit >= 0) || !(shares >= 1) || (limit !== -1 && limit < reservation)
    || typeof o['sharesLevel'] !== 'string' || !(LEVELS as readonly string[]).includes(o['sharesLevel'])) {
    throw new ValidationError(`Recursos de ${what} inválidos.`);
  }
  return { reservation, limit, shares, sharesLevel: o['sharesLevel'] as ResourceAllocation['sharesLevel'] };
}

const DEVICE_OPS = ['add-nic', 'edit-nic', 'add-disk', 'extend-disk', 'remove-disk', 'add-cdrom', 'edit-cdrom', 'add-floppy', 'add-scsi', 'edit-video', 'remove-device'];
function parseDeviceChanges(v: unknown): DeviceChange[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 20) throw new ValidationError('Alterações de dispositivos inválidas.');
  return v.map((raw): DeviceChange => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ValidationError('Alteração de dispositivo inválida.');
    const o = raw as Record<string, unknown>;
    const op = o['op'];
    if (typeof op !== 'string' || !DEVICE_OPS.includes(op)) throw new ValidationError('Alteração de dispositivo desconhecida.');
    const text = (k: string, max = 512): string => { const x = o[k]; if (typeof x !== 'string' || x.length > max) throw new ValidationError(`Campo inválido: ${k}.`); return x; };
    const opt = (k: string): string | undefined => (o[k] === undefined ? undefined : text(k));
    const int = (k: string): number => { const x = o[k]; if (typeof x !== 'number' || !Number.isInteger(x)) throw new ValidationError(`Campo inválido: ${k}.`); return x; };
    const size = (k: string): number => { const x = o[k]; if (typeof x !== 'number' || !Number.isFinite(x)) throw new ValidationError(`Campo inválido: ${k}.`); return x; };
    const bool = (k: string): boolean => { if (typeof o[k] !== 'boolean') throw new ValidationError(`Campo inválido: ${k}.`); return o[k] as boolean; };
    const mode = (): 'client' | 'iso' => { const m = text('mode', 10); if (m !== 'client' && m !== 'iso') throw new ValidationError('Modo do CD/DVD inválido.'); return m; };
    const prov = (): 'thin' | 'thick-lazy' | 'thick-eager' => { const p = text('provisioning', 12); if (p !== 'thin' && p !== 'thick-lazy' && p !== 'thick-eager') throw new ValidationError('Provisionamento inválido.'); return p; };
    switch (op) {
      case 'add-nic': { const t = text('adapterType', 16); if (!(NIC_TYPES as readonly string[]).includes(t)) throw new ValidationError('Tipo de adaptador inválido.'); return { op, adapterType: t as NicType, network: text('network', 200), startConnected: bool('startConnected') }; }
      case 'edit-nic': { const n = opt('network'); return { op, key: int('key'), ...(n !== undefined ? { network: n } : {}), ...(o['startConnected'] !== undefined ? { startConnected: bool('startConnected') } : {}) }; }
      case 'add-disk': return { op, sizeGiB: size('sizeGiB'), datastore: text('datastore', 200), provisioning: prov() };
      case 'extend-disk': return { op, key: int('key'), sizeGiB: size('sizeGiB') };
      case 'remove-disk': return { op, key: int('key'), deleteFiles: bool('deleteFiles') };
      case 'add-cdrom': { const p = opt('isoPath'); return { op, mode: mode(), ...(p !== undefined ? { isoPath: p } : {}), startConnected: bool('startConnected') }; }
      case 'edit-cdrom': { const p = opt('isoPath'); return { op, key: int('key'), mode: mode(), ...(p !== undefined ? { isoPath: p } : {}), startConnected: bool('startConnected') }; }
      case 'add-floppy': return { op };
      case 'add-scsi': { const t = text('scsiType', 16); if (!SCSI_TYPES.some((s) => s.id === t)) throw new ValidationError('Tipo de controlador SCSI inválido.'); return { op, scsiType: t as ScsiType }; }
      case 'edit-video': return { op, videoRamKiB: int('videoRamKiB') };
      default: return { op: 'remove-device', key: int('key') };
    }
  });
}

export function parseEditVm(input: unknown) {
  const { connectionId, vmId, o } = parseVmRef(input);
  const change: VmConfigChange = {};
  if (o['name'] !== undefined) change.name = parseName(o['name']);
  if (o['guestId'] !== undefined) {
    if (typeof o['guestId'] !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(o['guestId'])) throw new ValidationError('Sistema operacional convidado inválido.');
    change.guestId = o['guestId'];
  }
  if (o['annotation'] !== undefined) {
    if (typeof o['annotation'] !== 'string' || o['annotation'].length > 2000) throw new ValidationError('As anotações aceitam até 2000 caracteres.');
    change.annotation = o['annotation'];
  }
  for (const [key, field, max] of [['numCpu', 'vCPUs', 128], ['coresPerSocket', 'núcleos por soquete', 128], ['memoryMiB', 'memória', 6128000]] as const) {
    if (o[key] === undefined) continue;
    const v = o[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw new ValidationError(`Valor inválido para ${field}.`);
    change[key] = v;
  }
  if (change.numCpu !== undefined && change.coresPerSocket !== undefined && change.numCpu % change.coresPerSocket !== 0) {
    throw new ValidationError('O total de vCPUs deve ser múltiplo dos núcleos por soquete.');
  }
  for (const key of ['memoryHotAddEnabled', 'cpuHotAddEnabled'] as const) {
    if (o[key] === undefined) continue;
    if (typeof o[key] !== 'boolean') throw new ValidationError(`Campo inválido: ${key}.`);
    change[key] = o[key];
  }
  if (o['cpuAllocation'] !== undefined) change.cpuAllocation = parseAlloc(o['cpuAllocation'], 'CPU');
  if (o['memoryAllocation'] !== undefined) change.memoryAllocation = parseAlloc(o['memoryAllocation'], 'memória');
  if (o['clipboardEnabled'] !== undefined) {
    if (typeof o['clipboardEnabled'] !== 'boolean') throw new ValidationError('Campo inválido: clipboardEnabled.');
    change.clipboardEnabled = o['clipboardEnabled'];
  }
  if (o['deviceChanges'] !== undefined) change.deviceChanges = parseDeviceChanges(o['deviceChanges']);
  if (Object.keys(change).length === 0) throw new ValidationError('Nenhuma alteração informada.');
  return { connectionId, vmId, change, confirmed: o['confirmed'] === true };
}
