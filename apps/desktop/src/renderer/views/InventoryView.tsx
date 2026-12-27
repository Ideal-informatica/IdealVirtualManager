import { useMemo, useState, type MouseEvent } from 'react';
import { CAPABILITY_NAMES, PLATFORM_LABELS } from '@ivm/core';
import type { ConnectionInventoryDTO, InventoryDTO, VmDTO } from '@ivm/shared';
import { Empty, StatusBadge } from '../components';
import { CAPABILITY_LABELS, KIND_LABELS, POWER_LABELS, capabilityText } from '../labels';
import type { VmActions } from '../vmActions';
import { compareVmNames } from '../vm-order';
import { DatastoreCatalog } from './DatastoreCatalog';

interface Props {
  data: InventoryDTO | null;
  /** null = todos os servidores; id = só a lista daquele servidor. */
  connectionId: string | null;
  actions: VmActions;
  onOpenVm: (connectionId: string, vmId: string) => void;
  serverTab?: 'vms'|'datastores';
  onServerTab?: (tab:'vms'|'datastores')=>void;
  onContext: (e: MouseEvent, entry: ConnectionInventoryDTO, vm: VmDTO) => void;
}

export function InventoryView({ data, connectionId, actions, onOpenVm, onContext, serverTab='vms', onServerTab }: Props) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const entries = useMemo(() => (data?.connections ?? []).filter((c) => !connectionId || c.connection.id === connectionId), [data, connectionId]);
  const rows = useMemo(() => entries.flatMap((entry) =>
    entry.hosts.flatMap((h) => h.vms.map((vm) => ({ entry, host: h, vm })))
      .filter(({ vm, host }) => !q || [vm.name, vm.id, host.name, vm.ipAddress ?? '', POWER_LABELS[vm.powerState]]
        .some((s) => s.toLowerCase().includes(q)))).sort((a,b)=>compareVmNames(a.vm,b.vm)), [entries, q]);

  if (!data || entries.length === 0) return <Empty title="Inventário vazio">Cadastre uma conexão para listar as máquinas virtuais.</Empty>;
  const server = connectionId ? entries[0]!.connection : null;

  return (
    <section>
      <h2>{server ? server.name : 'Inventário'}</h2>
      {server && (
        <p className="muted">
          {PLATFORM_LABELS[server.platform]} · {server.host}:{server.port} · <StatusBadge status={server.status} /> · {rows.length} máquina(s) virtual(is)
        </p>
      )}
      {server?.platform==='esxi'&&<nav className="tabs" aria-label="Recursos do servidor ESXi">
        <button className={serverTab==='vms'?'active':''} aria-pressed={serverTab==='vms'} onClick={()=>onServerTab?.('vms')}>Máquinas virtuais</button>
        <button className={serverTab==='datastores'?'active':''} aria-pressed={serverTab==='datastores'} onClick={()=>onServerTab?.('datastores')}>Datastores</button>
      </nav>}
      {server?.platform==='esxi'&&serverTab==='datastores'?<DatastoreCatalog key={server.id} connection={server}/>:<>
      {entries.map((e) => e.error && <p key={e.connection.id} role="alert" className="error-text">{e.connection.name}: {e.error}</p>)}
      <input type="search" placeholder="Buscar por nome, ID, host, IP ou estado" aria-label="Buscar" value={query} onChange={(e) => setQuery(e.target.value)} />
      <table>
        <thead><tr><th>Nome</th><th>Tipo</th><th>Estado</th><th>IP</th><th>Host/Nó</th><th>Plataforma</th><th>Ações</th></tr></thead>
        <tbody>
          {rows.map(({ entry, host, vm }) => (
            <tr key={vm.id} onContextMenu={(e) => { e.preventDefault(); onContext(e, entry, vm); }}>
              <td><button className="vm-link" onClick={() => onOpenVm(entry.connection.id, vm.id)}>{vm.name}</button>{entry.simulated && <small className="muted"> (simulada)</small>}</td>
              <td>{KIND_LABELS[vm.kind]}</td><td>{POWER_LABELS[vm.powerState]}</td>
              <td>{vm.ipAddress ?? '—'}</td><td>{host.name}</td><td>{PLATFORM_LABELS[entry.connection.platform]}</td>
              <td className="vm-actions">{actions.rowButtons(entry, vm)}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="muted">Nenhum resultado.</td></tr>}
        </tbody>
      </table>
      <p className="muted">Dica: clique no nome para abrir a VM ou use o botão direito do mouse para ver todas as ações.</p>

      <h3>Capacidades por conexão</h3>
      <p className="muted">Ações só aparecem quando existem de verdade e a conexão permite escrita.</p>
      {entries.map(({ connection, capabilities, error }) => (
        <details key={connection.id} className="caps">
          <summary>{connection.name} <StatusBadge status={connection.status} /></summary>
          {error && <p role="alert" className="error-text">{error}</p>}
          {capabilities && (
            <ul className="plain">
              {CAPABILITY_NAMES.map((n) => <li key={n}><strong>{CAPABILITY_LABELS[n]}:</strong> {capabilityText(capabilities[n])}</li>)}
            </ul>
          )}
        </details>
      ))}
      </>}
    </section>
  );
}
