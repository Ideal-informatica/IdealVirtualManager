import { APP_TITLE, APP_VERSION } from '../app-version';
import { useFlash, useSidebar } from './workspace-ui';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { ConnectionDTO, ConnectionInventoryDTO, DashboardDTO, InventoryDTO, VmDTO } from '@ivm/shared';
import { errorMessage, unwrap } from './api';
import { ContextMenu, Empty, ErrorBanner, type MenuItem } from './components';
import { Sidebar, type ContextTarget, type View } from './Sidebar';
import { useVmActions } from './vmActions';
import { DockerView } from './views/DockerView';
import { ConnectionsView } from './views/ConnectionsView';
import { DashboardView } from './views/DashboardView';
import { InventoryView, type ServerTab, type VmFilter } from './views/InventoryView';
import { SshView } from './views/SshView';
import { EsxiTasksView } from './views/EsxiTasksView';
import { AboutView } from './views/AboutView';
import { VmPage } from './views/VmDetailPanel';

export function App() {
  const [view, setView] = useState<View>('dashboard');
  const [inventoryFilter,setInventoryFilter]=useState<VmFilter>('all');
  const [inventoryPlatform,setInventoryPlatform]=useState<ConnectionDTO['platform']|null>(null);
  const [serverTab,setServerTab]=useState<ServerTab>('info');
  const [dockerRefresh, refreshDocker] = useState(0);
  const [sshMode, setSshMode] = useState<'servers' | 'workspace' | 'sftp'>('servers');
  const [sel, setSel] = useState<{ connectionId: string | null; vmId: string | null; tab?: 'console' }>({ connectionId: null, vmId: null });
  const [connections, setConnections] = useState<ConnectionDTO[]>([]);
  const [inventory, setInventory] = useState<InventoryDTO | null>(null);
  const [dashboard, setDashboard] = useState<DashboardDTO | null>(null);
  const sidebar = useSidebar(view === 'about' ? null : view !== 'ssh' ? 'virtualization'
    : sshMode === 'servers' ? 'servers' : sshMode === 'workspace' ? 'files' : null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [error, setError] = useFlash(5000, hovered || focused);
  const [notice, setNotice] = useFlash(3000, hovered || focused);
  useEffect(() => {
    if (!error && !notice) { setHovered(false); setFocused(false); }
  }, [error, notice]);
  const [loading, setLoading] = useState(true);
  const [sshPrefill, setSshPrefill] = useState<{ name: string; host: string } | null>(null);
  const lastVirt = useRef<View>('dashboard');
  useEffect(() => { if (view !== 'ssh' && view !== 'about') lastVirt.current = view; }, [view]);
  const clearPrefill = useCallback(() => setSshPrefill(null), []);
  const openSshFor = useCallback((name: string, host: string) => { setSshPrefill({ name, host }); setView('ssh'); }, []);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const refresh = useCallback(async () => {
    try {
      const [c, i, d] = await Promise.all([
        unwrap(window.ivm.listConnections()), unwrap(window.ivm.getInventory()), unwrap(window.ivm.getDashboard()),
      ]);
      setConnections(c); setInventory(i); setDashboard(d);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { document.title=APP_TITLE; }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => window.ivm.onEsxiInventoryChanged?.(()=>void refresh()),[refresh]);

  const actions = useVmActions({ onChanged: refresh, onError: setError, onNotice: setNotice });

  const openServer = useCallback((connectionId: string, tab: ServerTab = 'info') => { setInventoryFilter('all');setInventoryPlatform(null);setSel({ connectionId, vmId: null }); setServerTab(tab); setView('server'); }, []);
  const openVm = useCallback((connectionId: string, vmId: string, tab?: 'console') => { setSel({ connectionId, vmId, ...(tab ? { tab } : {}) }); setView('vm'); }, []);
  const entryOf = (id: string | null): ConnectionInventoryDTO | undefined => inventory?.connections.find((c) => c.connection.id === id);

  const openMenu = (e: MouseEvent, items: MenuItem[]) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, items }); };
  const vmContext = (e: MouseEvent, entry: ConnectionInventoryDTO, vm: VmDTO) =>
    openMenu(e, actions.vmMenu(entry, vm, (tab) => (tab === 'ssh' ? openSshFor(vm.name, vm.ipAddress ?? '') : openVm(entry.connection.id, vm.id, tab))));

  const testServer = async (c: ConnectionDTO | ConnectionInventoryDTO['connection']) => {
    setError(null);
    try { setNotice(`${c.name}: ${(await unwrap(window.ivm.testConnection(c.id))).message}`); } catch (err) { setError(errorMessage(err)); }
    await refresh();
  };
  const contextOf = (e: MouseEvent, t: ContextTarget) => {
    const entry = entryOf(t.connectionId);
    if (!entry) return;
    if (t.kind === 'vm') {
      const vm = entry.hosts.flatMap((h) => h.vms).find((v) => v.id === t.vmId);
      if (vm) vmContext(e, entry, vm);
      return;
    }
    openMenu(e, [
      ...(entry.connection.platform==='esxi'?[{label:'Explorar datastores',onClick:()=>openServer(entry.connection.id,'datastores')}]:[]),
      { label: 'Ver máquinas virtuais', onClick: () => openServer(entry.connection.id,'vms') },
      { label: 'Atualizar inventário', onClick: () => void refresh() },
      { label: 'Testar conexão', disabled: !entry.connection.enabled, onClick: () => void testServer(entry.connection) },
      { separator: true, label: '' },
      { label: 'Gerenciar conexão…', onClick: () => setView('connections') },
    ]);
  };

  const pageEntry = entryOf(sel.connectionId);
  const pageVm = pageEntry?.hosts.flatMap((h) => h.vms).find((v) => v.id === sel.vmId);

  return (
    <div data-collapsed={sidebar.collapsed} className={view === 'ssh' ? 'shell no-side ssh-shell' : view === 'about' ? 'shell no-side about-shell' : 'shell'}>
      <header className="topbar">
        {sidebar.button}
        <strong>Ideal Virtual Manager <small className="app-version">v{APP_VERSION}</small></strong>
        <nav className="topnav" aria-label="Seções">
          <button className={view !== 'ssh' && view !== 'about' ? 'active' : ''} onClick={() => setView(lastVirt.current)}>Virtualização</button>
          <button aria-label="Servidores" className={view === 'ssh' && sshMode === 'servers' ? 'active' : ''} onClick={() => { setSshMode('servers'); setView('ssh'); }}>▣ Servidores</button>
          <button aria-label="Terminal SSH" className={view === 'ssh' && sshMode === 'workspace' ? 'active' : ''} onClick={() => { setSshMode('workspace'); setView('ssh'); }}>⌨ Terminal SSH</button>
          <button aria-label="Gerenciador SFTP" className={view === 'ssh' && sshMode === 'sftp' ? 'active' : ''} onClick={() => { setSshMode('sftp'); setView('ssh'); }}>▤ Gerenciador SFTP</button>
          <button aria-label="Sobre" title="Sobre o desenvolvedor" className={view === 'about' ? 'active' : ''} onClick={() => setView('about')}>Sobre</button>
        </nav>
        {inventory?.simulated && (
          <span className="sim-banner" role="note">
            Há conexões simuladas (ambientes de demonstração): os dados delas são fictícios.
          </span>
        )}
        <span className="spacer" />
        <button onClick={() => view === 'docker' ? refreshDocker(n => n + 1) : void refresh()}>Atualizar</button>
      </header>
      {view !== 'ssh' && view !== 'about' && <Sidebar view={view} inventory={inventory} selectedConnectionId={sel.connectionId} selectedVmId={sel.vmId}
        onNavigate={v=>{if(v==='inventory'){setInventoryFilter('all');setInventoryPlatform(null);}setView(v);}} onSelectServer={openServer} onSelectVm={openVm} onContext={contextOf} />}
      <div className="ivm-flashes" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
        <ErrorBanner message={error} onClose={() => { setFocused(false); setError(null); }} />
        {notice && <div className="notice" role="status"><span>{notice}</span>
          <button className="link" aria-label="Fechar aviso" onClick={() => { setFocused(false); setNotice(null); }}>×</button>
        </div>}
      </div>
      <main className="content">
        {loading && view !== 'about' && <p>Carregando…</p>}
        {view === 'docker' && <DockerView refresh={dockerRefresh} onServers={() => { setSshMode('servers'); setView('ssh'); }} onNotice={setNotice} />}
        {view === 'about' && <AboutView />}
        {!loading && view === 'dashboard' && <DashboardView data={dashboard} inventory={inventory} onGoToConnections={() => setView('connections')} onShowVms={(filter,platform)=>{setInventoryFilter(filter);setInventoryPlatform(platform??null);setView('inventory');}} onOpenDocker={()=>setView('docker')}/>}
        {!loading && view === 'connections' && <ConnectionsView onDocker={() => setView('docker')} connections={connections} inventory={inventory} onChanged={refresh} onError={setError} />}
        {!loading && view === 'inventory' && <InventoryView data={inventory} connectionId={null} filter={inventoryFilter} onFilter={setInventoryFilter} platform={inventoryPlatform} actions={actions} onOpenVm={openVm} onContext={vmContext} />}
        {!loading && view === 'server' && <InventoryView data={inventory} connectionId={sel.connectionId} filter={inventoryFilter} onFilter={setInventoryFilter} actions={actions} onOpenVm={openVm} onContext={vmContext} serverTab={serverTab} onServerTab={setServerTab} onChanged={refresh} />}
        {!loading && view === 'vm' && (pageEntry && pageVm
          ? <VmPage key={`${pageVm.id}:${sel.tab ?? ''}`} entry={pageEntry} vm={pageVm} actions={actions} reloadToken={inventory} initialTab={sel.tab ?? 'resumo'} onNotice={setNotice} onError={setError} onBack={() => openServer(pageEntry.connection.id,'vms')} onOpenSsh={openSshFor} />
          : <Empty title="Máquina virtual não encontrada"><p>Ela pode ter sido removida ou renomeada.</p><button onClick={() => setView('inventory')}>Voltar ao inventário</button></Empty>)}
        <div className="ssh-view-host" style={{ display: view === 'ssh' ? 'flex' : 'none' }}>
          <SshView prefill={sshPrefill} onPrefillUsed={clearPrefill} isActiveView={view === 'ssh'} workspaceMode={sshMode} onWorkspaceModeChange={setSshMode} onNotice={setNotice} onError={setError} />
        </div>
      </main>
      {!loading&&(view==='server'||view==='vm')&&pageEntry?.connection.platform==='esxi'&&!pageEntry.simulated&&<EsxiTasksView key={pageEntry.connection.id} connection={pageEntry.connection}/>}
      {actions.dialogs}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
    </div>
  );
}
