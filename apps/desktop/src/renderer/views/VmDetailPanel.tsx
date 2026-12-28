import { useCallback, useEffect, useState } from 'react';
import type { ConnectionInventoryDTO, VmDTO, VmDetailsDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { POWER_LABELS } from '../labels';
import { VmIconButton, VmStateIcon } from '../vm-icons';
import { ConsoleView } from './ConsoleView';
import type { VmActions } from '../vmActions';

interface Props { entry: ConnectionInventoryDTO; vm: VmDTO; actions: VmActions; reloadToken: unknown; onBack: () => void; initialTab?: 'resumo' | 'console'; onNotice: (m: string) => void; onError: (m: string | null) => void; onOpenSsh: (name: string, host: string) => void }

const dash = (v: string | number | null | undefined, unit = '') => (v === null || v === undefined || v === '' ? '—' : `${v}${unit}`);
const TOOLS: Record<string, string> = { guestToolsRunning: 'Em execução', guestToolsNotRunning: 'Não está em execução', guestToolsExecutingScripts: 'Executando scripts' };

/** Página da VM selecionada: SOMENTE os dados dela (Resumo/Hardware) e suas ações. */
export function VmPage({ entry, vm, actions, reloadToken, onBack, initialTab, onNotice, onError, onOpenSsh }: Props) {
  const [d, setD] = useState<VmDetailsDTO | null>(null);
  const [tab, setTab] = useState<'resumo' | 'hardware' | 'console'>(initialTab ?? 'resumo');
  const [failed, setFailed] = useState<string | null>(null);
  const connectionId = entry.connection.id;

  const load = useCallback(async () => {
    setFailed(null);
    try { setD(await unwrap(window.ivm.getVmDetails({ connectionId, vmId: vm.id }))); } catch (e) { setD(null); setFailed(errorMessage(e)); }
  }, [connectionId, vm.id]);
  useEffect(() => { void load(); }, [load, reloadToken]);

  const header = (
    <header>
      <button onClick={onBack}>← {entry.connection.name}</button>
      <h3 className="vm-name"><VmStateIcon state={vm.powerState}/>{vm.name} <small className="muted">({POWER_LABELS[vm.powerState]})</small></h3>
      <div className="vm-actions">
        {actions.rowButtons(entry, vm)}
        {vm.ipAddress && <VmIconButton icon="terminal" label="SSH…" onClick={()=>onOpenSsh(vm.name,vm.ipAddress!)}/>}
        {actions.canEdit(entry) && <VmIconButton icon="edit" label="Renomear…" disabled={actions.busy} onClick={()=>actions.openRename(entry,vm)}/>}
        {actions.canEdit(entry) && <VmIconButton icon="settings" label="Editar configurações…" disabled={actions.busy} onClick={()=>actions.openEdit(entry,vm)}/>}
        {actions.readOnly(entry) && <small className="muted">Somente leitura: edição desativada</small>}
      </div>
    </header>
  );

  if (failed) return <div className="panel" role="alert">{header}<p className="error-text">Não foi possível ler os detalhes da VM: {failed}</p><button onClick={() => void load()}>Tentar de novo</button></div>;
  if (!d) return <div className="panel">{header}<p>Carregando detalhes…</p></div>;

  const deviceSummary = (kind: string, label: string, summary: string): string => {
    if (kind === 'disk') { const x = d.disks.find((k) => k.label === label); if (x) return `${x.sizeGiB} GiB — ${x.fileName || 'sem arquivo'}`; }
    if (kind === 'nic') { const x = d.nics.find((k) => k.label === label); if (x) return `${x.network || '—'} — ${x.macAddress || '—'} (${x.adapterType})`; }
    return summary || '—';
  };

  return (
    <div className="panel" aria-label={`Detalhes de ${d.name}`} data-console-shortcuts={tab==='console'?'':undefined} tabIndex={tab==='console'?-1:undefined}>
      {header}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'resumo'} className={tab === 'resumo' ? 'active' : ''} onClick={() => setTab('resumo')}>Resumo</button>
        <button role="tab" aria-selected={tab === 'hardware'} className={tab === 'hardware' ? 'active' : ''} onClick={() => setTab('hardware')}>Hardware</button>
        {entry.capabilities?.console.status === 'supported' && <button role="tab" aria-selected={tab === 'console'} className={tab === 'console' ? 'active' : ''} onClick={() => setTab('console')}>Console</button>}
      </div>
      {tab === 'console' ? (
        <ConsoleView connectionId={connectionId} vmId={vm.id} vmName={d.name} powered={vm.powerState === 'on'} clipboardEnabled={d.clipboardEnabled}
          canEdit={actions.canEdit(entry)} vmrcAllowed={entry.connection.platform==='esxi'&&!entry.simulated&&entry.connection.enabled&&entry.connection.tlsStatus==='trusted'&&!entry.connection.readOnly} onError={onError}
          onClipboardEnabled={() => { void (async () => { try { const r = await unwrap(window.ivm.editVm({ connectionId, vmId: vm.id, clipboardEnabled: true, confirmed: true })); onNotice(`${d.name}: ${r.message} Reinicie a VM para valer.`); await load(); } catch (e) { onError(errorMessage(e)); } })(); }} />
      ) : tab === 'resumo' ? (
        <dl className="kv">
          <div><dt>Sistema operacional</dt><dd>{dash(d.guestOs)}</dd></div>
          <div><dt>VMware Tools</dt><dd>{d.toolsStatus ? (TOOLS[d.toolsStatus] ?? d.toolsStatus) : '—'}</dd></div>
          <div><dt>Endereço IP</dt><dd>{dash(d.ipAddress)}</dd></div>
          <div><dt>Host</dt><dd>{dash(d.hostName)}</dd></div>
          <div><dt>Versão da VM</dt><dd>{dash(d.hardwareVersion)}</dd></div>
          <div><dt>vCPUs</dt><dd>{dash(d.numCpu)}{d.coresPerSocket ? ` (${d.coresPerSocket} núcleo(s) por soquete)` : ''}</dd></div>
          <div><dt>Memória</dt><dd>{dash(d.memoryMiB, ' MiB')}</dd></div>
          <div><dt>Uso de CPU</dt><dd>{dash(d.cpuUsageMhz, ' MHz')}</dd></div>
          <div><dt>Uso de memória</dt><dd>{dash(d.memoryUsageMiB, ' MiB')}</dd></div>
          <div><dt>Arquivo .vmx</dt><dd>{dash(d.vmxPath)}</dd></div>
          <div><dt>Anotações</dt><dd>{d.annotation || '—'}</dd></div>
        </dl>
      ) : (
        <table>
          <thead><tr><th>Hardware</th><th>Resumo</th></tr></thead>
          <tbody>
            <tr><td>Memória</td><td>{dash(d.memoryMiB, ' MB')}</td></tr>
            <tr><td>CPUs</td><td>{dash(d.numCpu)}</td></tr>
            {d.devices.filter((x) => !x.hidden).map((x) => <tr key={x.key}><td>{x.label}</td><td>{deviceSummary(x.kind, x.label, x.summary)}</td></tr>)}
          </tbody>
        </table>
      )}
    </div>
  );
}
