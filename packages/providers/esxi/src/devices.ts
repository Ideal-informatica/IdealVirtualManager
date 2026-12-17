import { ValidationError, NIC_TYPES, SCSI_TYPES, type DeviceChange } from '@ivm/core';
import { esc } from './xml';

export interface RawDevice { key: number; type: string; xml: string; controllerKey: number | null; unitNumber: number | null; busNumber: number | null }

/** Extrai os <VirtualDevice> do texto SOAP BRUTO para ecoá-los de volta ao host (edição segura, sem perder campos). */
export function extractRawDevices(text: string): RawDevice[] {
  const out: RawDevice[] = [];
  const re = /<VirtualDevice\b([^>]*)>([\s\S]*?)<\/VirtualDevice>/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const body = m[2] ?? '';
    const n = (t: string) => { const x = body.match(new RegExp(`<${t}>(-?\\d+)</${t}>`)); return x ? Number(x[1]) : null; };
    out.push({ key: n('key') ?? 0, type: (m[1] ?? '').match(/xsi:type="([^"]+)"/)?.[1] ?? '', xml: m[0], controllerKey: n('controllerKey'), unitNumber: n('unitNumber'), busNumber: n('busNumber') });
  }
  return out;
}

const asDevice = (xml: string) => xml.replace(/^<VirtualDevice\b/, '<device').replace(/<\/VirtualDevice>$/, '</device>');
function setValue(xml: string, tag: string, value: string | number): string {
  const re = new RegExp(`<${tag}>[^<]*</${tag}>`);
  if (!re.test(xml)) throw new ValidationError(`O dispositivo não possui o campo ${tag}.`);
  return xml.replace(re, `<${tag}>${value}</${tag}>`);
}
function replaceBlock(xml: string, tag: string, block: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*?(?:/>|>[\\s\\S]*?</${tag}>)`);
  if (!re.test(xml)) throw new ValidationError(`O dispositivo não possui o bloco ${tag}.`);
  return xml.replace(re, block);
}
const connectable = (start: boolean, connected: boolean) =>
  `<connectable><startConnected>${start}</startConnected><allowGuestControl>true</allowGuestControl><connected>${connected}</connected></connectable>`;
const change = (op: 'add' | 'edit' | 'remove', device: string, fileOp?: 'create' | 'destroy') =>
  `<deviceChange><operation>${op}</operation>${fileOp ? `<fileOperation>${fileOp}</fileOperation>` : ''}${device}</deviceChange>`;

const SCSI_RE = /SCSIController|LsiLogic|BusLogic|ParaVirtualSCSI/;
const SCSI_XSI: Record<string, string> = { lsilogic: 'VirtualLsiLogicController', lsilogicsas: 'VirtualLsiLogicSASController', pvscsi: 'ParaVirtualSCSIController', buslogic: 'VirtualBusLogicController' };

export interface BuildCtx { vmName: string; vmxPath: string | null }

/** Monta os <deviceChange> na ordem do esquema VIM. Lança ValidationError para pedidos inválidos (nada é enviado). */
export function buildDeviceChanges(changes: DeviceChange[], raw: RawDevice[], ctx: BuildCtx): string {
  let nextKey = -101;
  const taken = new Map<number, Set<number>>(); // unidades usadas por controlador (inclui as deste lote)
  const used = (ck: number) => {
    if (!taken.has(ck)) taken.set(ck, new Set(raw.filter((d) => d.controllerKey === ck && d.unitNumber !== null).map((d) => d.unitNumber as number)));
    return taken.get(ck)!;
  };
  const find = (key: number, kind: RegExp, what: string): RawDevice => {
    const d = raw.find((x) => x.key === key);
    if (!d || !kind.test(d.type)) throw new ValidationError(`${what} não encontrado na VM (chave ${key}).`);
    return d;
  };
  const freeSlot = (ctrl: RawDevice, max: number, skip: number[] = []): number => {
    const u = used(ctrl.key);
    for (let i = 0; i < max; i++) if (!u.has(i) && !skip.includes(i)) { u.add(i); return i; }
    throw new ValidationError('O controlador não tem porta livre. Adicione outro controlador.');
  };
  const out: string[] = [];

  for (const c of changes) {
    switch (c.op) {
      case 'add-nic': {
        if (!(NIC_TYPES as readonly string[]).includes(c.adapterType)) throw new ValidationError('Tipo de adaptador de rede inválido.');
        if (!c.network || c.network.length > 200) throw new ValidationError('Escolha a rede do adaptador.');
        out.push(change('add', `<device xsi:type="Virtual${c.adapterType}"><key>${nextKey--}</key><backing xsi:type="VirtualEthernetCardNetworkBackingInfo"><deviceName>${esc(c.network)}</deviceName></backing>${connectable(c.startConnected, false)}<addressType>generated</addressType></device>`));
        break;
      }
      case 'edit-nic': {
        let x = find(c.key, /^Virtual(E1000|E1000e|Vmxnet|PCNet|Sriov)/, 'Adaptador de rede').xml;
        if (c.network !== undefined) {
          if (!c.network || c.network.length > 200) throw new ValidationError('Rede inválida.');
          x = setValue(x, 'deviceName', esc(c.network)).replace(/<network\b[^>]*>[^<]*<\/network>/, '');
        }
        if (c.startConnected !== undefined) x = x.replace(/(<connectable>[\s\S]*?<startConnected>)[^<]*(<\/startConnected>)/, `$1${c.startConnected}$2`);
        out.push(change('edit', asDevice(x)));
        break;
      }
      case 'add-disk': {
        if (!Number.isFinite(c.sizeGiB) || c.sizeGiB < 1 || c.sizeGiB > 62000) throw new ValidationError('Tamanho do disco inválido (1 a 62000 GB).');
        if (!c.datastore || /[\][]/.test(c.datastore)) throw new ValidationError('Escolha o datastore do disco.');
        if (!['thin', 'thick-lazy', 'thick-eager'].includes(c.provisioning)) throw new ValidationError('Provisionamento inválido.');
        const ctrl = raw.find((d) => SCSI_RE.test(d.type) && (used(d.key).size < 15));
        if (!ctrl) throw new ValidationError('A VM não tem controlador SCSI com porta livre. Adicione um controlador SCSI antes.');
        const unit = freeSlot(ctrl, 16, [7]);
        const vmDir = ctx.vmxPath?.match(/^\[[^\]]+\]\s*([^/]+)\//)?.[1] ?? ctx.vmName;
        const file = `[${c.datastore}] ${vmDir}/${ctx.vmName}_${Math.random().toString(16).slice(2, 6)}.vmdk`;
        const thin = c.provisioning === 'thin';
        out.push(change('add', `<device xsi:type="VirtualDisk"><key>${nextKey--}</key><backing xsi:type="VirtualDiskFlatVer2BackingInfo"><fileName>${esc(file)}</fileName><diskMode>persistent</diskMode><thinProvisioned>${thin}</thinProvisioned>${c.provisioning === 'thick-eager' ? '<eagerlyScrub>true</eagerlyScrub>' : ''}</backing><controllerKey>${ctrl.key}</controllerKey><unitNumber>${unit}</unitNumber><capacityInKB>${Math.round(c.sizeGiB * 1048576)}</capacityInKB></device>`, 'create'));
        break;
      }
      case 'extend-disk': {
        const d = find(c.key, /^VirtualDisk$/, 'Disco');
        const cur = Number(d.xml.match(/<capacityInKB>(\d+)<\/capacityInKB>/)?.[1] ?? 0);
        const kb = Math.round(c.sizeGiB * 1048576);
        if (!Number.isFinite(kb) || kb <= cur) throw new ValidationError('Só é possível AUMENTAR o disco (o novo tamanho deve ser maior que o atual).');
        let x = setValue(d.xml, 'capacityInKB', kb);
        if (/<capacityInBytes>/.test(x)) x = setValue(x, 'capacityInBytes', kb * 1024);
        out.push(change('edit', asDevice(x)));
        break;
      }
      case 'remove-disk': {
        out.push(change('remove', asDevice(find(c.key, /^VirtualDisk$/, 'Disco').xml), c.deleteFiles ? 'destroy' : undefined));
        break;
      }
      case 'add-cdrom': {
        const ide = raw.find((d) => /IDEController/.test(d.type) && used(d.key).size < 2);
        if (!ide) throw new ValidationError('A VM não tem porta IDE livre para outro CD/DVD.');
        const unit = freeSlot(ide, 2);
        out.push(change('add', `<device xsi:type="VirtualCdrom"><key>${nextKey--}</key>${cdBacking(c.mode, c.isoPath)}${connectable(c.startConnected, false)}<controllerKey>${ide.key}</controllerKey><unitNumber>${unit}</unitNumber></device>`));
        break;
      }
      case 'edit-cdrom': {
        let x = find(c.key, /^VirtualCdrom$/, 'Unidade de CD/DVD').xml;
        x = replaceBlock(x, 'backing', cdBacking(c.mode, c.isoPath));
        x = /<connectable>/.test(x) ? replaceBlock(x, 'connectable', connectable(c.startConnected, c.mode === 'iso' && c.startConnected)) : x;
        out.push(change('edit', asDevice(x)));
        break;
      }
      case 'add-floppy': {
        const sio = raw.find((d) => /SIOController/.test(d.type));
        if (!sio) throw new ValidationError('A VM não tem controlador de disquete.');
        const unit = freeSlot(sio, 2);
        out.push(change('add', `<device xsi:type="VirtualFloppy"><key>${nextKey--}</key><backing xsi:type="VirtualFloppyRemoteDeviceBackingInfo"><deviceName></deviceName></backing>${connectable(false, false)}<controllerKey>${sio.key}</controllerKey><unitNumber>${unit}</unitNumber></device>`));
        break;
      }
      case 'add-scsi': {
        const type = SCSI_XSI[c.scsiType];
        if (!type || !SCSI_TYPES.some((s) => s.id === c.scsiType)) throw new ValidationError('Tipo de controlador SCSI inválido.');
        const buses = new Set(raw.filter((d) => SCSI_RE.test(d.type)).map((d) => d.busNumber));
        const bus = [0, 1, 2, 3].find((b) => !buses.has(b));
        if (bus === undefined) throw new ValidationError('A VM já tem o máximo de 4 controladores SCSI.');
        buses.add(bus);
        out.push(change('add', `<device xsi:type="${type}"><key>${nextKey--}</key><busNumber>${bus}</busNumber><sharedBus>noSharing</sharedBus></device>`));
        break;
      }
      case 'edit-video': {
        if (!Number.isInteger(c.videoRamKiB) || c.videoRamKiB < 1024 || c.videoRamKiB > 262144) throw new ValidationError('Memória de vídeo inválida (1 a 256 MB).');
        const v = find(raw.find((d) => /VideoCard/.test(d.type))?.key ?? -1, /VideoCard/, 'Placa de vídeo');
        out.push(change('edit', asDevice(setValue(v.xml, 'videoRamSizeInKB', c.videoRamKiB))));
        break;
      }
      case 'remove-device': {
        const d = raw.find((x) => x.key === c.key);
        if (!d || !/^Virtual(E1000|E1000e|Vmxnet|PCNet|Sriov|Cdrom|Floppy)|SCSIController|LsiLogic|BusLogic|ParaVirtualSCSI/.test(d.type)) {
          throw new ValidationError('Este dispositivo não pode ser removido pelo programa.');
        }
        out.push(change('remove', asDevice(d.xml)));
        break;
      }
      default: throw new ValidationError('Alteração de dispositivo desconhecida.');
    }
  }
  return out.join('');
}

function cdBacking(mode: 'client' | 'iso', isoPath?: string): string {
  if (mode === 'iso') {
    if (!isoPath || !/^\[[^\]]+\]\s+.+\.iso$/i.test(isoPath) || isoPath.length > 512) throw new ValidationError('Escolha um arquivo ISO válido do datastore.');
    return `<backing xsi:type="VirtualCdromIsoBackingInfo"><fileName>${esc(isoPath)}</fileName></backing>`;
  }
  return '<backing xsi:type="VirtualCdromRemotePassthroughBackingInfo"><deviceName></deviceName><exclusive>false</exclusive></backing>';
}
