import { useMemo, useState, type MouseEvent } from 'react';
import { PLATFORM_LABELS } from '@ivm/core';
import type { ConnectionInventoryDTO, InventoryDTO, VmDTO } from '@ivm/shared';
import { Empty, StatusBadge } from '../components';
import { KIND_LABELS, POWER_LABELS } from '../labels';
import type { VmActions } from '../vmActions';
import { compareVmNames } from '../vm-order';
import { DatastoreCatalog } from './DatastoreCatalog';
import { EsxiLocalImport } from './EsxiLocalImport';
import { EsxiServerInfo } from './EsxiServerInfo';
import { EsxiTasksView } from './EsxiTasksView';
export type ServerTab='info'|'vms'|'datastores'|'tasks';

interface Props {
  data: InventoryDTO | null;
  /** null = todos os servidores; id = só a lista daquele servidor. */
  connectionId: string | null;
  actions: VmActions;
  onOpenVm: (connectionId: string, vmId: string) => void;
  serverTab?: ServerTab;
  onServerTab?: (tab:ServerTab)=>void;
  onChanged?: () => Promise<void> | void;
  onContext: (e: MouseEvent, entry: ConnectionInventoryDTO, vm: VmDTO) => void;
}

export function InventoryView({ data, connectionId, actions, onOpenVm, onContext, serverTab='info', onServerTab, onChanged }: Props) {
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
      <header className="inventory-header">
        <div>
          <h2>{server ? server.name : 'Inventário'}</h2>
          {server && <p className="muted">{PLATFORM_LABELS[server.platform]} · {server.host}:{server.port} · <StatusBadge status={server.status} /> · {entries[0]!.hosts.reduce((n,h)=>n+h.vms.length,0)} máquina(s) virtual(is)</p>}
        </div>
        {server?.platform === 'esxi' && !entries[0]!.simulated && <EsxiLocalImport key={server.id} connection={server} onChanged={onChanged ?? (()=>undefined)}/>}
      </header>
      {server?.platform==='esxi'&&<nav className="tabs" aria-label="Recursos do servidor ESXi">
        <button className={serverTab==='info'?'active':''} aria-pressed={serverTab==='info'} onClick={()=>onServerTab?.('info')}>Informações</button>
        <button className={serverTab==='vms'?'active':''} aria-pressed={serverTab==='vms'} onClick={()=>onServerTab?.('vms')}>Máquinas virtuais</button>
        <button className={serverTab==='datastores'?'active':''} aria-pressed={serverTab==='datastores'} onClick={()=>onServerTab?.('datastores')}>Datastores</button>
        <button className={serverTab==='tasks'?'active':''} aria-pressed={serverTab==='tasks'} onClick={()=>onServerTab?.('tasks')}>Tarefas</button>
      </nav>}
      {server?.platform==='esxi'&&serverTab==='tasks'?<EsxiTasksView key={server.id} connection={server}/>:server?.platform==='esxi'&&serverTab==='datastores'?<DatastoreCatalog key={server.id} connection={server}/>:server?.platform==='esxi'&&serverTab==='info'?<EsxiServerInfo key={server.id} entry={entries[0]!}/>:<>
      {entries.map((e) => e.error && <p key={e.connection.id} role="alert" className="error-text">{e.connection.name}: {e.error}</p>)}
      <p className="muted">Dica: clique no nome para abrir a VM ou use o botão direito do mouse para ver todas as ações.</p>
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

      </>}
    </section>
  );
}
