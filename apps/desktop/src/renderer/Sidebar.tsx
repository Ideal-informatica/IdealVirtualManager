import { useState, type MouseEvent } from 'react';
import { PLATFORM_LABELS } from '@ivm/core';
import type { InventoryDTO } from '@ivm/shared';
import { POWER_LABELS } from './labels';
import { compareVmNames } from './vm-order';
import { VmStateIcon } from './vm-icons';

export type View = 'dashboard' | 'connections' | 'inventory' | 'server' | 'vm' | 'docker' | 'ssh' | 'about';
export type ContextTarget = { kind: 'server'; connectionId: string } | { kind: 'vm'; connectionId: string; vmId: string };

const NAV: Array<['dashboard' | 'inventory' | 'connections' | 'docker', string]> = [
  ['dashboard', 'Painel'], ['inventory', 'Inventário'], ['docker', 'Docker'], ['connections', 'Conexões'],
];

interface Props {
  view: View; onNavigate: (v: 'dashboard' | 'inventory' | 'connections' | 'docker') => void; inventory: InventoryDTO | null;
  selectedConnectionId: string | null; selectedVmId: string | null;
  onSelectServer: (connectionId: string) => void; onSelectVm: (connectionId: string, vmId: string) => void;
  onContext: (e: MouseEvent, target: ContextTarget) => void;
}

/** Árvore: a SETA recolhe/expande; clicar no NOME abre a lista (servidor) ou a página (VM). */
export function Sidebar({ view, onNavigate, inventory, selectedConnectionId, selectedVmId, onSelectServer, onSelectVm, onContext }: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const isOpen = (id: string) => !closed.has(id);
  const toggle = (id: string) => setClosed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const caret = (id: string, name: string) => (
    <button className="caret" aria-label={`${isOpen(id) ? 'Recolher' : 'Expandir'} ${name}`} aria-expanded={isOpen(id)} onClick={() => toggle(id)}>{isOpen(id) ? '▾' : '▸'}</button>
  );
  return (
    <aside className="sidebar">
      <nav aria-label="Navegação principal">
        {NAV.map(([id, label]) => (
          <button key={id} className={view === id ? 'nav active' : 'nav'} aria-current={view === id ? 'page' : undefined}
            onClick={() => onNavigate(id)}>{label}</button>
        ))}
      </nav>
      <div className="tree" aria-label="Árvore de inventário" role="tree">
        {inventory?.connections.length === 0 && <p className="muted">Sem conexões.</p>}
        {inventory?.connections.map(({ connection, hosts }) => (
          <div key={connection.id} role="treeitem" aria-expanded={isOpen(connection.id)}>
            <div className="node">
              {caret(connection.id, connection.name)}
              <button className={view === 'server' && selectedConnectionId === connection.id ? 'node-name sel' : 'node-name'}
                onClick={() => onSelectServer(connection.id)}
                onContextMenu={(e) => { e.preventDefault(); onContext(e, { kind: 'server', connectionId: connection.id }); }}>
                {connection.name} <small>({PLATFORM_LABELS[connection.platform]})</small>
              </button>
            </div>
            {isOpen(connection.id) && hosts.map((h) => (
              <div key={h.id} className="children">
                <div className="node">
                  {caret(h.id, h.name)}
                  <span className="host-name">{h.name}</span>
                </div>
                {isOpen(h.id) && (
                  <ul>
                    {[...h.vms].sort(compareVmNames).map((vm) => (
                      <li key={vm.id} title={POWER_LABELS[vm.powerState]}>
                        <VmStateIcon state={vm.powerState}/>{' '}
                        <button className={view === 'vm' && vm.id === selectedVmId ? 'vm-link sel' : 'vm-link'}
                          onClick={() => onSelectVm(connection.id, vm.id)}
                          onContextMenu={(e) => { e.preventDefault(); onContext(e, { kind: 'vm', connectionId: connection.id, vmId: vm.id }); }}>{vm.name}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}
