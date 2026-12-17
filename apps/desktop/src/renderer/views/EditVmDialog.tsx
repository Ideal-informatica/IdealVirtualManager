import { useEffect, useMemo, useState } from 'react';
import { SCSI_TYPES, type DeviceChange, type GuestOsOption, type NicType, type ResourceAllocation, type ScsiType, type SharesLevel, type VmDevice } from '@ivm/core';
import type { EditVmRequest, VmDetailsDTO, VmDeviceOptionsDTO, VmEditOptionsDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog, ContextMenu } from '../components';
import { FAMILY_LABELS, POWER_LABELS, SHARES_LABELS } from '../labels';

interface Props {
  connectionId: string; vmId: string;
  onClose: () => void; onSaved: (message: string) => void; onError: (m: string | null) => void;
}

const fmtMiB = (m: number) => {
  if (m >= 1048576 && m % 1048576 === 0) return `${m / 1048576} TB`;
  return m >= 1024 && m % 1024 === 0 ? `${m / 1024} GB` : `${m} MB`;
};
const PRESETS = [4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152];
const SHARE_BASE = { cpu: { low: 500, normal: 1000, high: 2000 }, mem: { low: 5, normal: 10, high: 20 } } as const;
const divisors = (n: number, max: number) => Array.from({ length: Math.min(n, max) }, (_, i) => i + 1).filter((d) => n % d === 0);

/** Carrega os detalhes e as opções do próprio ESXi; só então mostra o formulário. */
export function EditVmDialog(props: Props) {
  const [data, setData] = useState<{ d: VmDetailsDTO; o: VmEditOptionsDTO; dopts: VmDeviceOptionsDTO | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const ref = { connectionId: props.connectionId, vmId: props.vmId };
    void (async () => {
      try {
        const [d, o, dopts] = await Promise.all([unwrap(window.ivm.getVmDetails(ref)), unwrap(window.ivm.getVmEditOptions(ref)), unwrap(window.ivm.getVmDeviceOptions(ref)).catch(() => null)]);
        if (alive) setData({ d, o, dopts });
      } catch (e) { if (alive) setErr(errorMessage(e)); }
    })();
    return () => { alive = false; };
  }, [props.connectionId, props.vmId]);

  if (err) return <div className="overlay"><div className="dialog" role="alertdialog"><h3>Não foi possível abrir a edição</h3><p className="error-text">{err}</p><div className="actions"><button onClick={props.onClose}>Fechar</button></div></div></div>;
  if (!data) return <div className="overlay"><div className="dialog" role="dialog"><p>Carregando as opções do servidor…</p></div></div>;
  return <EditForm {...props} d={data.d} o={data.o} dopts={data.dopts} />;
}

interface AllocState { level: SharesLevel; customShares: string; reservation: string; unlimited: boolean; limit: string }
const allocInit = (a: ResourceAllocation | null): AllocState => ({
  level: a?.sharesLevel ?? 'normal', customShares: String(a?.shares ?? 1000), reservation: String(a?.reservation ?? 0),
  unlimited: !a || a.limit === -1, limit: String(a && a.limit !== -1 ? a.limit : 0),
});

interface UiDev extends VmDevice { uid: string; isNew: boolean; removed: boolean; deleteFiles: boolean; datastore: string; nicType: string; scsiNew?: ScsiType }
const ADD_LABELS = { nic: 'Adaptador de rede', disk: 'Disco rígido', cdrom: 'Unidade de CD/DVD', floppy: 'Unidade de disquete', scsi: 'Controlador SCSI' } as const;
const REMOVABLE = new Set(['nic', 'disk', 'cdrom', 'floppy', 'scsi']);
const VIDEO_MB = [4, 8, 16, 32, 64, 128, 256];

function EditForm({ connectionId, d, o, dopts, onClose, onSaved, onError }: Props & { d: VmDetailsDTO; o: VmEditOptionsDTO; dopts: VmDeviceOptionsDTO | null }) {
  const [tab, setTab] = useState<'hardware' | 'options' | 'resources'>('hardware');
  const [sel, setSel] = useState<string>('memory');
  const [showAll, setShowAll] = useState(false);
  const [name, setName] = useState(d.name);
  const [guestId, setGuestId] = useState(d.guestId ?? '');
  const [note, setNote] = useState(d.annotation);
  const [cpu, setCpu] = useState(d.numCpu ?? 1);
  const [cores, setCores] = useState(d.coresPerSocket ?? 1);
  const [mem, setMem] = useState(d.memoryMiB ?? 1024);
  const [memText, setMemText] = useState(String(d.memoryMiB ?? 1024));
  const [unit, setUnit] = useState<'MB' | 'GB'>((d.memoryMiB ?? 0) >= 1024 && (d.memoryMiB ?? 0) % 1024 === 0 ? 'GB' : 'MB');
  const [cpuHot, setCpuHot] = useState(d.cpuHotAddEnabled ?? false);
  const [memHot, setMemHot] = useState(d.memoryHotAddEnabled ?? false);
  const [cpuA, setCpuA] = useState<AllocState>(allocInit(d.cpuAllocation));
  const [memA, setMemA] = useState<AllocState>(allocInit(d.memoryAllocation));
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const running = d.powerState !== 'off';
  const [devs, setDevs] = useState<UiDev[]>(() => d.devices.map((x) => ({ ...x, uid: `k${x.key}`, isNew: false, removed: false, deleteFiles: false, datastore: '', nicType: x.adapterType ?? '' })));
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const [seq, setSeq] = useState(1);
  const orig = (x: UiDev) => d.devices.find((k) => k.key === x.key);
  const patch = (uid: string, p: Partial<UiDev>) => setDevs((l) => l.map((x) => (x.uid === uid ? { ...x, ...p } : x)));
  const nets = dopts?.networks ?? []; const stores = dopts?.datastores ?? []; const isos = dopts?.isoFiles ?? [];
  const addDevice = (kind: keyof typeof ADD_LABELS) => {
    const uid = `n${seq}`; setSeq(seq + 1);
    const base: UiDev = { key: -seq, kind, label: ADD_LABELS[kind], summary: '', hidden: false, uid, isNew: true, removed: false, deleteFiles: false, datastore: stores[0]?.name ?? '', nicType: '' };
    if (kind === 'nic') Object.assign(base, { network: nets[0] ?? '', adapterType: (dopts?.nicTypes ?? []).includes('Vmxnet3') ? 'Vmxnet3' : (dopts?.nicTypes?.[0] ?? 'E1000'), startConnected: true });
    if (kind === 'disk') Object.assign(base, { sizeGiB: 10, provisioning: 'thin' });
    if (kind === 'cdrom') Object.assign(base, { backing: 'client', startConnected: false });
    if (kind === 'scsi') base.scsiNew = 'lsilogic';
    setDevs((l) => [...l, base]); setSel(`dev:${uid}`);
  };
  const removeSelected = () => {
    const x = devs.find((k) => `dev:${k.uid}` === sel); if (!x) return;
    if (x.isNew) { setDevs((l) => l.filter((k) => k.uid !== x.uid)); setSel('memory'); } else patch(x.uid, { removed: true });
  };

  const guests: GuestOsOption[] = useMemo(() => {
    const list = [...o.guestOsList];
    if (d.guestId && !list.some((g) => g.id === d.guestId)) list.unshift({ id: d.guestId, family: 'unknown', fullName: d.guestOs ?? d.guestId });
    return list;
  }, [o, d]);
  const families = [...new Set(guests.map((g) => g.family))];
  const family = guests.find((g) => g.id === guestId)?.family ?? families[0] ?? '';

  const setMemoryMiB = (m: number) => { setMem(m); setMemText(unit === 'GB' ? String(m / 1024) : String(m)); };
  const onMemText = (t: string) => {
    setMemText(t);
    const v = Number(t.replace(',', '.'));
    if (t.trim() !== '' && Number.isFinite(v) && v > 0) setMem(Math.round((unit === 'GB' ? v * 1024 : v)));
  };
  const onUnit = (u: 'MB' | 'GB') => { setUnit(u); setMemText(u === 'GB' ? String(mem / 1024) : String(mem)); };
  const onTotalCpu = (n: number) => { setCpu(n); if (n % cores !== 0 || cores > o.cpu.maxCoresPerSocket) setCores(1); };

  const sharesOf = (a: AllocState, kind: 'cpu' | 'mem'): number =>
    a.level === 'custom' ? Number(a.customShares) : SHARE_BASE[kind][a.level] * (kind === 'cpu' ? cpu : mem);
  const allocOut = (a: AllocState, kind: 'cpu' | 'mem'): ResourceAllocation => ({
    reservation: Number(a.reservation), limit: a.unlimited ? -1 : Number(a.limit), sharesLevel: a.level, shares: sharesOf(a, kind),
  });
  const allocChanged = (a: AllocState, orig: ResourceAllocation | null, kind: 'cpu' | 'mem') => {
    const n = allocOut(a, kind);
    const base = orig ?? { reservation: 0, limit: -1, sharesLevel: 'normal' as SharesLevel, shares: 0 };
    return n.reservation !== base.reservation || n.limit !== base.limit || n.sharesLevel !== base.sharesLevel || (n.sharesLevel === 'custom' && n.shares !== base.shares);
  };

  // ---- diferenças em relação ao que o ESXi informou
  const payload: Omit<EditVmRequest, 'connectionId' | 'vmId'> = {};
  const changes: Array<[string, string, string]> = [];
  if (name.trim() !== d.name) { payload.name = name.trim(); changes.push(['Nome', d.name, name.trim()]); }
  if (guestId && guestId !== (d.guestId ?? '')) { payload.guestId = guestId; changes.push(['Sistema operacional', d.guestOs ?? d.guestId ?? '—', guests.find((g) => g.id === guestId)?.fullName ?? guestId]); }
  if (note !== d.annotation) { payload.annotation = note; changes.push(['Anotações', d.annotation || '(vazio)', note || '(vazio)']); }
  if (cpu !== (d.numCpu ?? 1) || cores !== (d.coresPerSocket ?? 1)) {
    payload.numCpu = cpu; payload.coresPerSocket = cores;
    changes.push(['vCPUs', `${d.numCpu ?? '—'} (${d.coresPerSocket ?? '—'} núcleo(s)/soquete)`, `${cpu} (${cores} núcleo(s)/soquete)`]);
  }
  if (mem !== (d.memoryMiB ?? 0)) { payload.memoryMiB = mem; changes.push(['Memória', d.memoryMiB ? fmtMiB(d.memoryMiB) : '—', fmtMiB(mem)]); }
  if (cpuHot !== (d.cpuHotAddEnabled ?? false)) { payload.cpuHotAddEnabled = cpuHot; changes.push(['Adição de CPU a quente', d.cpuHotAddEnabled ? 'sim' : 'não', cpuHot ? 'sim' : 'não']); }
  if (memHot !== (d.memoryHotAddEnabled ?? false)) { payload.memoryHotAddEnabled = memHot; changes.push(['Adição de memória a quente', d.memoryHotAddEnabled ? 'sim' : 'não', memHot ? 'sim' : 'não']); }
  if (allocChanged(cpuA, d.cpuAllocation, 'cpu')) { payload.cpuAllocation = allocOut(cpuA, 'cpu'); changes.push(['Recursos de CPU', 'atual', `reserva ${cpuA.reservation} MHz, limite ${cpuA.unlimited ? 'ilimitado' : `${cpuA.limit} MHz`}, shares ${SHARES_LABELS[cpuA.level]}`]); }
  if (allocChanged(memA, d.memoryAllocation, 'mem')) { payload.memoryAllocation = allocOut(memA, 'mem'); changes.push(['Recursos de memória', 'atual', `reserva ${memA.reservation} MB, limite ${memA.unlimited ? 'ilimitado' : `${memA.limit} MB`}, shares ${SHARES_LABELS[memA.level]}`]); }

  const deviceChanges: DeviceChange[] = [];
  const devNotes: Array<[string, string, string]> = [];
  for (const x of devs) {
    const o0 = orig(x);
    if (x.isNew) {
      if (x.removed) continue;
      if (x.kind === 'nic') { deviceChanges.push({ op: 'add-nic', adapterType: x.adapterType as NicType, network: x.network ?? '', startConnected: x.startConnected ?? true }); devNotes.push(['Adicionar adaptador de rede', '—', `${x.adapterType} na rede ${x.network}`]); }
      if (x.kind === 'disk') { deviceChanges.push({ op: 'add-disk', sizeGiB: x.sizeGiB ?? 0, datastore: x.datastore, provisioning: x.provisioning ?? 'thin' }); devNotes.push(['Adicionar disco', '—', `${x.sizeGiB} GB em ${x.datastore} (${x.provisioning})`]); }
      if (x.kind === 'cdrom') { deviceChanges.push({ op: 'add-cdrom', mode: x.backing === 'iso' ? 'iso' : 'client', ...(x.backing === 'iso' ? { isoPath: x.isoPath ?? '' } : {}), startConnected: x.startConnected ?? false }); devNotes.push(['Adicionar CD/DVD', '—', x.backing === 'iso' ? (x.isoPath ?? '') : 'Client Device']); }
      if (x.kind === 'floppy') { deviceChanges.push({ op: 'add-floppy' }); devNotes.push(['Adicionar disquete', '—', 'Client Device']); }
      if (x.kind === 'scsi') { deviceChanges.push({ op: 'add-scsi', scsiType: x.scsiNew ?? 'lsilogic' }); devNotes.push(['Adicionar controlador SCSI', '—', SCSI_TYPES.find((t) => t.id === x.scsiNew)?.label ?? '']); }
    } else if (x.removed) {
      if (x.kind === 'disk') { deviceChanges.push({ op: 'remove-disk', key: x.key, deleteFiles: x.deleteFiles }); devNotes.push([`Remover ${x.label}`, x.fileName ?? '', x.deleteFiles ? 'ARQUIVOS SERÃO EXCLUÍDOS' : 'arquivos mantidos no datastore']); }
      else { deviceChanges.push({ op: 'remove-device', key: x.key }); devNotes.push([`Remover ${x.label}`, x.summary, '—']); }
    } else if (o0) {
      if (x.kind === 'nic' && (x.network !== o0.network || x.startConnected !== o0.startConnected)) {
        deviceChanges.push({ op: 'edit-nic', key: x.key, ...(x.network !== o0.network ? { network: x.network ?? '' } : {}), ...(x.startConnected !== o0.startConnected ? { startConnected: x.startConnected ?? false } : {}) });
        devNotes.push([`${x.label}`, `${o0.network} / ${o0.startConnected ? 'conecta ao ligar' : 'não conecta'}`, `${x.network} / ${x.startConnected ? 'conecta ao ligar' : 'não conecta'}`]);
      }
      if (x.kind === 'disk' && (x.sizeGiB ?? 0) !== (o0.sizeGiB ?? 0)) { deviceChanges.push({ op: 'extend-disk', key: x.key, sizeGiB: x.sizeGiB ?? 0 }); devNotes.push([`${x.label} (tamanho)`, `${o0.sizeGiB} GB`, `${x.sizeGiB} GB`]); }
      if (x.kind === 'cdrom' && x.backing !== 'other' && (x.backing !== o0.backing || x.isoPath !== o0.isoPath || x.startConnected !== o0.startConnected)) {
        deviceChanges.push({ op: 'edit-cdrom', key: x.key, mode: x.backing === 'iso' ? 'iso' : 'client', ...(x.backing === 'iso' ? { isoPath: x.isoPath ?? '' } : {}), startConnected: x.startConnected ?? false });
        devNotes.push([x.label, o0.backing === 'iso' ? (o0.isoPath ?? 'ISO') : 'Client Device', x.backing === 'iso' ? (x.isoPath ?? '') : 'Client Device']);
      }
      if (x.kind === 'video' && x.videoRamKiB !== o0.videoRamKiB) { deviceChanges.push({ op: 'edit-video', videoRamKiB: x.videoRamKiB ?? 0 }); devNotes.push(['Memória de vídeo', `${Math.round((o0.videoRamKiB ?? 0) / 1024)} MB`, `${Math.round((x.videoRamKiB ?? 0) / 1024)} MB`]); }
    }
  }
  if (deviceChanges.length) { payload.deviceChanges = deviceChanges; changes.push(...devNotes); }

  const validate = (): string | null => {
    if (changes.length === 0) return 'Nenhuma alteração para salvar.';
    if (!name.trim() || name.trim().length > 80 || /[\\/%]/.test(name)) return 'Options: nome inválido (1 a 80 caracteres, sem \\, / ou %).';
    if (note.length > 2000) return 'Options: as anotações aceitam até 2000 caracteres.';
    if (!Number.isInteger(mem) || mem < 4 || mem % 4 !== 0) return 'Hardware › Memória: use um múltiplo de 4 MB.';
    if (mem > o.memory.maxMiB) return `Hardware › Memória: o máximo aceito para este sistema é ${fmtMiB(o.memory.maxMiB)}.`;
    for (const [label, a, kind] of [['CPU', cpuA, 'cpu'], ['memória', memA, 'mem']] as const) {
      const r = Number(a.reservation); const l = Number(a.limit);
      if (!Number.isInteger(r) || r < 0) return `Resources › ${label}: reserva inválida.`;
      if (!a.unlimited && (!Number.isInteger(l) || l < r)) return `Resources › ${label}: o limite deve ser maior ou igual à reserva.`;
      if (a.level === 'custom' && !(Number(a.customShares) >= 1)) return `Resources › ${label}: informe os shares personalizados.`;
      if (kind === 'mem' && r > mem) return 'Resources › memória: a reserva não pode passar da memória configurada.';
    }
    for (const x of devs) {
      if (x.removed) continue;
      if (x.kind === 'nic' && x.isNew && !x.network) return 'Hardware › Adaptador de rede: escolha a rede.';
      if (x.kind === 'disk') {
        if (!(Number(x.sizeGiB) >= 1)) return 'Hardware › Disco: informe o tamanho em GB.';
        if (x.isNew && !x.datastore) return 'Hardware › Disco: escolha o datastore.';
        const o0 = orig(x); if (o0 && (x.sizeGiB ?? 0) < (o0.sizeGiB ?? 0)) return 'Hardware › Disco: só é possível aumentar o tamanho.';
      }
      if (x.kind === 'cdrom' && x.backing === 'iso' && !x.isoPath) return 'Hardware › CD/DVD: escolha o arquivo ISO.';
    }
    return null;
  };

  const save = async () => {
    setReview(false); setBusy(true); onError(null);
    try {
      const r = await unwrap(window.ivm.editVm({ connectionId, vmId: d.id, ...payload, confirmed: true }));
      onSaved(`${d.name}: ${r.message}`);
    } catch (e) { onError(errorMessage(e)); setBusy(false); }
  };

  // ---- painéis
  const visible: UiDev[] = devs.filter((x) => x.isNew || showAll || !x.hidden);
  const summaryOf = (x: UiDev): string => {
    if (x.isNew) return x.kind === 'disk' ? `${x.sizeGiB} GB (novo)` : x.kind === 'nic' ? `${x.network ?? ''} (novo)` : x.kind === 'cdrom' ? (x.backing === 'iso' ? 'Arquivo ISO (novo)' : 'Client Device (novo)') : 'novo';
    if (x.kind === 'disk') return `${x.sizeGiB ?? '?'} GB`;
    if (x.kind === 'nic') return x.network || x.summary;
    if (x.kind === 'cdrom') return x.backing === 'iso' ? (x.isoPath ?? 'ISO') : x.summary;
    if (x.kind === 'video') return `${Math.round((x.videoRamKiB ?? 0) / 1024)} MB`;
    return x.summary;
  };
  const markers = [['min', o.memory.minMiB], ['rec', o.memory.recommendedMiB], ['max', o.memory.maxMiB], ['host', o.memory.hostPhysicalMiB]] as const;
  const presets = [...PRESETS.filter((p) => p < o.memory.maxMiB), o.memory.maxMiB]; // a régua termina no máximo aceito pelo host

  const memoryPane = (
    <div className="pane-mem">
      <div>
        <label className="inline">Tamanho da memória:
          <input aria-label="Tamanho da memória" inputMode="decimal" value={memText} onChange={(e) => onMemText(e.target.value)} />
          <select aria-label="Unidade" value={unit} onChange={(e) => onUnit(e.target.value as 'MB' | 'GB')}><option>MB</option><option>GB</option></select>
        </label>
        <p className="muted">Clique em uma marca da régua para escolher o valor. Atual: <strong>{fmtMiB(mem)}</strong></p>
        <ul className="legend">
          {o.memory.maxMiB > 0 && <li><i className="m-max" /> Máximo suportado para este sistema: {fmtMiB(o.memory.maxMiB)}</li>}
          {o.memory.hostPhysicalMiB !== null && <li><i className="m-host" /> Memória física do host: {fmtMiB(o.memory.hostPhysicalMiB)}</li>}
          {o.memory.recommendedMiB !== null && <li><i className="m-rec" /> Padrão recomendado: {fmtMiB(o.memory.recommendedMiB)}</li>}
          <li><i className="m-min" /> Mínimo recomendado: {fmtMiB(o.memory.minMiB)}</li>
        </ul>
        {mem < o.memory.minMiB && <p className="warn">Abaixo do mínimo recomendado para este sistema operacional.</p>}
        {o.memory.hostPhysicalMiB !== null && mem > o.memory.hostPhysicalMiB && <p className="warn">Maior que a memória física do host.</p>}
        {!o.fromServer && <p className="muted">Limites padrão (o host não informou as opções).</p>}
      </div>
      <div className="scale" role="listbox" aria-label="Régua de memória">
        {[...presets].reverse().map((p, i, arr) => {
          const lower = arr[i + 1] ?? 0;
          const tags = markers.filter(([, v]) => v !== null && v > lower && v <= p).map(([k]) => k);
          return (
            <button key={p} role="option" aria-selected={mem === p} className={`tick${p <= mem ? ' fill' : ''}`} onClick={() => setMemoryMiB(p)}>
              <span>{fmtMiB(p)}</span>{tags.map((t) => <i key={t} className={`m-${t}`} />)}
            </button>
          );
        })}
      </div>
    </div>
  );

  const cpuPane = (
    <div>
      <label className="inline">Número de vCPUs:
        <select aria-label="Número de vCPUs" value={cpu} onChange={(e) => onTotalCpu(Number(e.target.value))}>
          {[...new Set([...o.cpu.validCounts, cpu])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="inline">Núcleos por soquete:
        <select aria-label="Núcleos por soquete" value={cores} onChange={(e) => setCores(Number(e.target.value))}>
          {divisors(cpu, o.cpu.maxCoresPerSocket).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <p>Soquetes virtuais: <strong>{Math.max(1, Math.floor(cpu / cores))}</strong></p>
      <p className="muted">As opções vêm do próprio ESXi para esta VM.</p>
    </div>
  );

  const selDev = devs.find((k) => `dev:${k.uid}` === sel);
  const attachedDisks = (x: UiDev) => devs.filter((k) => k.kind === 'disk' && !k.removed && k.controllerKey === x.key).length;
  const canRemove = !!selDev && !selDev.removed && REMOVABLE.has(selDev.kind) && !(selDev.kind === 'scsi' && !selDev.isNew && attachedDisks(selDev) > 0);

  const devicePane = (x: UiDev | undefined) => {
    if (!x) return null;
    if (x.removed) return <div><h4>{x.label}</h4><p className="warn">Será removido ao confirmar.</p><button onClick={() => patch(x.uid, { removed: false })}>Desfazer remoção</button></div>;
    const note = !REMOVABLE.has(x.kind) && x.kind !== 'video' ? <p className="muted">Dispositivo gerenciado pelo ESXi (somente leitura).</p> : null;
    return (
      <div>
        <h4>{x.label}{x.isNew ? ' (novo)' : ''}</h4>
        {x.kind === 'nic' && (
          <div className="form one">
            <label>Rede
              <select aria-label="Rede" value={x.network ?? ''} onChange={(e) => patch(x.uid, { network: e.target.value })}>
                {[...new Set([...nets, x.network ?? ''])].filter(Boolean).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            {x.isNew
              ? <label>Tipo de adaptador<select aria-label="Tipo de adaptador" value={x.adapterType} onChange={(e) => patch(x.uid, { adapterType: e.target.value })}>{(dopts?.nicTypes ?? ['E1000', 'E1000e', 'Vmxnet3']).map((t) => <option key={t}>{t}</option>)}</select></label>
              : <p className="muted">Tipo: {x.adapterType} · MAC: {x.macAddress || 'gerado ao ligar'}</p>}
            <label className="check"><input type="checkbox" checked={x.startConnected ?? false} onChange={(e) => patch(x.uid, { startConnected: e.target.checked })} /> Conectar ao ligar</label>
          </div>
        )}
        {x.kind === 'disk' && (
          <div className="form one">
            <label>Tamanho (GB){!x.isNew && ' — só é possível aumentar'}
              <input aria-label="Tamanho do disco (GB)" inputMode="decimal" value={String(x.sizeGiB ?? '')} onChange={(e) => { const v = Number(e.target.value.replace(',', '.')); patch(x.uid, { sizeGiB: Number.isFinite(v) ? v : 0 }); }} />
            </label>
            {x.isNew ? (
              <>
                <label>Datastore
                  <select aria-label="Datastore" value={x.datastore} onChange={(e) => patch(x.uid, { datastore: e.target.value })}>
                    {stores.map((s2) => <option key={s2.name} value={s2.name}>{s2.name} ({s2.freeGiB} GB livres)</option>)}
                  </select>
                </label>
                <label>Provisionamento
                  <select aria-label="Provisionamento" value={x.provisioning} onChange={(e) => patch(x.uid, { provisioning: e.target.value as 'thin' | 'thick-lazy' | 'thick-eager' })}>
                    <option value="thin">Thin (aloca conforme o uso)</option><option value="thick-lazy">Thick, zerado sob demanda</option><option value="thick-eager">Thick, zerado na criação</option>
                  </select>
                </label>
              </>
            ) : (
              <>
                <p className="muted">Arquivo: {x.fileName || '—'} · {x.provisioning === 'thin' ? 'Thin' : 'Thick'}</p>
                <label className="check"><input type="checkbox" checked={x.deleteFiles} onChange={(e) => patch(x.uid, { deleteFiles: e.target.checked })} /> Ao remover, excluir também os arquivos do disco do datastore</label>
              </>
            )}
          </div>
        )}
        {x.kind === 'cdrom' && (x.backing === 'other' ? <p className="muted">Usa um dispositivo do host (somente leitura).</p> : (
          <div className="form one">
            <label className="check"><input type="radio" name={`cd-${x.uid}`} checked={x.backing !== 'iso'} onChange={() => patch(x.uid, { backing: 'client' })} /> Client Device (CD/DVD do computador que abrir o console)</label>
            <label className="check"><input type="radio" name={`cd-${x.uid}`} checked={x.backing === 'iso'} onChange={() => patch(x.uid, { backing: 'iso', isoPath: x.isoPath || isos[0] || '' })} /> Arquivo ISO do datastore</label>
            {x.backing === 'iso' && (
              <label>Arquivo ISO
                <select aria-label="Arquivo ISO" value={x.isoPath ?? ''} onChange={(e) => patch(x.uid, { isoPath: e.target.value })}>
                  {[...new Set([...isos, x.isoPath ?? ''])].filter(Boolean).map((i) => <option key={i} value={i}>{i}</option>)}
                </select>
              </label>
            )}
            {x.backing === 'iso' && isos.length === 0 && <p className="muted">Nenhum arquivo .iso encontrado nos datastores.</p>}
            <label className="check"><input type="checkbox" checked={x.startConnected ?? false} onChange={(e) => patch(x.uid, { startConnected: e.target.checked })} /> Conectar ao ligar</label>
          </div>
        ))}
        {x.kind === 'floppy' && <p className="muted">Unidade de disquete (Client Device). {x.isNew ? 'Será adicionada.' : 'Pode ser removida.'}</p>}
        {x.kind === 'scsi' && (
          x.isNew ? (
            <label>Tipo do controlador
              <select aria-label="Tipo do controlador SCSI" value={x.scsiNew} onChange={(e) => patch(x.uid, { scsiNew: e.target.value as ScsiType })}>{SCSI_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
            </label>
          ) : <p className="muted">{x.scsiType ?? x.summary} · barramento {x.busNumber ?? '?'}{attachedDisks(x) > 0 ? ` · ${attachedDisks(x)} disco(s) conectado(s): remova-os antes.` : ''}</p>
        )}
        {x.kind === 'video' && (
          <label className="inline">Memória de vídeo:
            <select aria-label="Memória de vídeo" value={Math.round((x.videoRamKiB ?? 0) / 1024)} onChange={(e) => patch(x.uid, { videoRamKiB: Number(e.target.value) * 1024 })}>
              {[...new Set([...VIDEO_MB, Math.round((x.videoRamKiB ?? 0) / 1024)])].sort((a2, b2) => a2 - b2).map((m) => <option key={m} value={m}>{m} MB</option>)}
            </select>
          </label>
        )}
        {note}
      </div>
    );
  };

  const hardwareTab = (
    <div className="props">
      <div className="props-list">
        <label className="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Mostrar todos os dispositivos</label>
        <div className="props-buttons">
          <button onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setAddMenu({ x: r.left, y: r.bottom }); }}>Add…</button>
          <button disabled={!canRemove} onClick={removeSelected}>Remove</button>
        </div>
        <table>
          <thead><tr><th>Hardware</th><th>Resumo</th></tr></thead>
          <tbody>
            <tr className={sel === 'memory' ? 'sel' : ''} onClick={() => setSel('memory')}><td><button className="vm-link">Memória</button></td><td>{fmtMiB(mem)}</td></tr>
            <tr className={sel === 'cpu' ? 'sel' : ''} onClick={() => setSel('cpu')}><td><button className="vm-link">CPUs</button></td><td>{cpu}</td></tr>
            {visible.map((x) => (
              <tr key={x.uid} className={`${sel === `dev:${x.uid}` ? 'sel' : ''}${x.removed ? ' removed' : ''}`} onClick={() => setSel(`dev:${x.uid}`)}>
                <td><button className="vm-link">{x.label}</button></td><td>{x.removed ? 'será removido' : summaryOf(x)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="props-pane">
        {sel === 'memory' ? memoryPane : sel === 'cpu' ? cpuPane : devicePane(selDev)}
      </div>
      {addMenu && <ContextMenu x={addMenu.x} y={addMenu.y} onClose={() => setAddMenu(null)}
        items={(Object.keys(ADD_LABELS) as Array<keyof typeof ADD_LABELS>).map((k) => ({ label: ADD_LABELS[k], onClick: () => addDevice(k) }))} />}
    </div>
  );

  const optionsTab = (
    <div className="form one">
      <label>Nome da máquina virtual<input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
      <label>Família do sistema operacional
        <select aria-label="Família do sistema operacional" value={family} onChange={(e) => { const first = guests.find((g) => g.family === e.target.value); if (first) setGuestId(first.id); }}>
          {families.map((f) => <option key={f} value={f}>{FAMILY_LABELS[f] ?? f}</option>)}
        </select>
      </label>
      <label>Versão do sistema operacional
        <select aria-label="Versão do sistema operacional" value={guestId} onChange={(e) => setGuestId(e.target.value)}>
          {guests.filter((g) => g.family === family).map((g) => <option key={g.id} value={g.id}>{g.fullName}</option>)}
        </select>
      </label>
      <label>Anotações<textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /></label>
      <fieldset><legend>Adição a quente (hot plug)</legend>
        <label className="check"><input type="checkbox" checked={cpuHot} disabled={o.supportsCpuHotAdd === false} onChange={(e) => setCpuHot(e.target.checked)} /> Habilitar adição de CPU a quente{o.supportsCpuHotAdd === false ? ' (não suportado por este SO)' : ''}</label>
        <label className="check"><input type="checkbox" checked={memHot} disabled={o.supportsMemoryHotAdd === false} onChange={(e) => setMemHot(e.target.checked)} /> Habilitar adição de memória a quente{o.supportsMemoryHotAdd === false ? ' (não suportado por este SO)' : ''}</label>
      </fieldset>
    </div>
  );

  const allocBox = (title: string, a: AllocState, set: (x: AllocState) => void, kind: 'cpu' | 'mem', unitLabel: string) => (
    <fieldset><legend>{title}</legend>
      <label>Shares
        <select aria-label={`Shares de ${title}`} value={a.level} onChange={(e) => set({ ...a, level: e.target.value as SharesLevel })}>
          {(Object.keys(SHARES_LABELS) as SharesLevel[]).map((k) => <option key={k} value={k}>{SHARES_LABELS[k]}</option>)}
        </select>
      </label>
      {a.level === 'custom'
        ? <label>Valor dos shares<input aria-label={`Valor dos shares de ${title}`} inputMode="numeric" value={a.customShares} onChange={(e) => set({ ...a, customShares: e.target.value })} /></label>
        : <p className="muted">Shares: {sharesOf(a, kind)}</p>}
      <label>Reserva ({unitLabel})<input aria-label={`Reserva de ${title}`} inputMode="numeric" value={a.reservation} onChange={(e) => set({ ...a, reservation: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={a.unlimited} onChange={(e) => set({ ...a, unlimited: e.target.checked })} /> Limite ilimitado</label>
      {!a.unlimited && <label>Limite ({unitLabel})<input aria-label={`Limite de ${title}`} inputMode="numeric" value={a.limit} onChange={(e) => set({ ...a, limit: e.target.value })} /></label>}
    </fieldset>
  );
  const resourcesTab = <div className="form two">{allocBox('CPU', cpuA, setCpuA, 'cpu', 'MHz')}{allocBox('Memória', memA, setMemA, 'mem', 'MB')}</div>;

  return (
    <div className="overlay">
      <div className="dialog xl" role="dialog" aria-labelledby="edit-title">
        <h3 id="edit-title">Propriedades da máquina virtual — {d.name}</h3>
        <p className="muted">Versão da máquina virtual: {d.hardwareVersion ?? '—'}</p>
        {running && <p className="warn">A VM está {POWER_LABELS[d.powerState].toLowerCase()}. Hardware, sistema operacional e hot-add exigem a VM desligada (salvo hot-add habilitado). Nome, anotações e Resources podem mudar com ela ligada. Se o ESXi recusar, ele informa o motivo e nada é alterado.</p>}
        <div className="tabs" role="tablist">
          {(['hardware', 'options', 'resources'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'hardware' ? 'Hardware' : t === 'options' ? 'Options' : 'Resources'}
            </button>
          ))}
        </div>
        <div className="tab-body">{tab === 'hardware' ? hardwareTab : tab === 'options' ? optionsTab : resourcesTab}</div>
        {problem && <p role="alert" className="error-text">{problem}</p>}
        <div className="actions">
          <button onClick={onClose}>Cancelar</button>
          <button className="primary" disabled={busy} onClick={() => { const p = validate(); setProblem(p); if (!p) setReview(true); }}>OK</button>
        </div>
      </div>
      {review && (
        <ConfirmDialog
          title="Aplicar estas alterações?"
          summary={[['Máquina virtual', d.name], ...changes.map(([k, a, b]): [string, string] => [k, `${a} → ${b}`]),
            ['Impacto', 'Altera a configuração da VM no ESXi.']]}
          confirmLabel="Aplicar"
          onCancel={() => setReview(false)}
          onConfirm={() => void save()}
        />
      )}
    </div>
  );
}
