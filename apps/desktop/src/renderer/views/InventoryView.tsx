import { useMemo, useState, type MouseEvent } from 'react';
import { PLATFORM_LABELS } from '@ivm/core';
import type { ConnectionInventoryDTO, InventoryDTO, VmDTO } from '@ivm/shared';
import { Empty, StatusBadge } from '../components';
import { POWER_LABELS } from '../labels';
import { VmStateIcon, vmSize } from '../vm-icons';
import type { VmActions } from '../vmActions';
import { compareVmNames } from '../vm-order';
import { DatastoreCatalog } from './DatastoreCatalog';
import { EsxiLocalImport } from './EsxiLocalImport';
import { EsxiServerInfo } from './EsxiServerInfo';
export type VmFilter='all'|VmDTO['powerState'];
export type ServerTab='info'|'vms'|'datastores';

interface Props {
  data: InventoryDTO | null;
  /** null = todos os servidores; id = só a lista daquele servidor. */
  connectionId: string | null;
  actions: VmActions;
  onOpenVm: (connectionId: string, vmId: string) => void;
  filter?: VmFilter;
  onFilter?: (filter:VmFilter)=>void;
  platform?: ConnectionInventoryDTO['connection']['platform'] | null;
  serverTab?: ServerTab;
  onServerTab?: (tab:ServerTab)=>void;
  onChanged?: () => Promise<void> | void;
  onContext: (e: MouseEvent, entry: ConnectionInventoryDTO, vm: VmDTO) => void;
}

export function InventoryView({ data, connectionId, actions, onOpenVm, onContext, serverTab='info', onServerTab, onChanged, filter='all', onFilter, platform=null }: Props) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const entries = useMemo(() => (data?.connections ?? []).filter((c) => (!connectionId || c.connection.id === connectionId)&&(!platform||c.connection.platform===platform)), [data, connectionId,platform]);
  const rows = useMemo(() => entries.flatMap((entry) =>
    entry.hosts.flatMap((h) => h.vms.map((vm) => ({ entry, host: h, vm })))
      .filter(({vm,host})=>(filter==='all'||vm.powerState===filter)&&(!q||[vm.name,vm.id,host.name,vm.ipAddress??'',vm.dnsName??'',POWER_LABELS[vm.powerState]].some(s=>s.toLowerCase().includes(q))))).sort((a,b)=>compareVmNames(a.vm,b.vm)),[entries,q,filter]);

  if (!data || entries.length === 0) return <Empty title="Inventário vazio">Cadastre uma conexão para listar as máquinas virtuais.</Empty>;
  const server = connectionId ? entries[0]!.connection : null;

  return (
    <section>
      <header className="inventory-header">
        <div>
          <h2>{server ? server.name : platform ? 'Inventário · '+PLATFORM_LABELS[platform] : 'Inventário'}</h2>
          {server && <p className="muted">{PLATFORM_LABELS[server.platform]} · {server.host}:{server.port} · <StatusBadge status={server.status} /> · {entries[0]!.hosts.reduce((n,h)=>n+h.vms.length,0)} máquina(s) virtual(is)</p>}
        </div>
        {server?.platform === 'esxi' && !entries[0]!.simulated && <EsxiLocalImport key={server.id} connection={server} onChanged={onChanged ?? (()=>undefined)}/>}
      </header>
      {server?.platform==='esxi'&&<nav className="tabs" aria-label="Recursos do servidor ESXi">
        <button className={serverTab==='info'?'active':''} aria-pressed={serverTab==='info'} onClick={()=>onServerTab?.('info')}>Informações</button>
        <button className={serverTab==='vms'?'active':''} aria-pressed={serverTab==='vms'} onClick={()=>onServerTab?.('vms')}>Máquinas virtuais</button>
        <button className={serverTab==='datastores'?'active':''} aria-pressed={serverTab==='datastores'} onClick={()=>onServerTab?.('datastores')}>Datastores</button>
      </nav>}
      {server?.platform==='esxi'&&serverTab==='datastores'?<DatastoreCatalog key={server.id} connection={server}/>:server?.platform==='esxi'&&serverTab==='info'?<EsxiServerInfo key={server.id} entry={entries[0]!}/>:<>
      {entries.map((e) => e.error && <p key={e.connection.id} role="alert" className="error-text">{e.connection.name}: {e.error}</p>)}
      <p className="muted">Dica: clique no nome para abrir a VM ou use o botão direito do mouse para ver todas as ações.</p>
      <div className="vm-list-filters"><input type="search" placeholder="Buscar por nome, ID, IP ou DNS" aria-label="Buscar" value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label="Filtrar estado das VMs" value={filter} onChange={e=>onFilter?.(e.target.value as VmFilter)}>
        <option value="all">Todos os estados</option>{(['on','off','suspended','unknown'] as const).map(state=><option key={state} value={state}>{POWER_LABELS[state]}</option>)}
      </select><span className="muted">{rows.length} VM(s)</span></div>
      <div className="vm-table-scroll"><table className="vm-inventory-table">
        <thead><tr><th>Nome</th><th title="Espaço utilizado e ainda não comprometido">Provisionado</th><th title="Espaço comprometido no datastore">Espaço usado</th><th>IP</th><th>Memória</th><th>Nome DNS</th><th>Ações</th></tr></thead>
        <tbody>
          {rows.map(({ entry, vm }) => (
            <tr key={vm.id} onContextMenu={(e) => { e.preventDefault(); onContext(e, entry, vm); }}>
              <td><span className="vm-name"><VmStateIcon state={vm.powerState}/><button className="vm-link" onClick={() => onOpenVm(entry.connection.id, vm.id)} title={entry.connection.name+' · '+POWER_LABELS[vm.powerState]}>{vm.name}</button></span>{entry.simulated && <small className="muted"> (simulada)</small>}</td>
              <td className="vm-size">{vmSize(vm.provisionedBytes)}</td><td className="vm-size">{vmSize(vm.usedBytes)}</td>
              <td>{vm.ipAddress ?? '—'}</td><td className="vm-size">{vmSize(vm.memoryMiB==null?null:vm.memoryMiB*1024*1024)}</td><td>{vm.dnsName||'—'}</td>
              <td className="vm-actions">{actions.rowButtons(entry, vm)}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="muted">Nenhum resultado.</td></tr>}
        </tbody>
      </table></div>

      </>}
    </section>
  );
}
