import { listIndex, focusItem, keyedItem } from '../keyboard-navigation';
import { DockerServerCatalog } from './DockerServerCatalog';
import { readDockerServerCatalog, writeDockerServerCatalog } from './docker-server-catalog';
import { machineInventory, machineKey, isMachineKey, replicasOf, readMachinePreferences, writeMachinePreferences, withPinnedMachines, type MachinePreferences } from './docker-machine-model';
import { DockerNetworkMembers } from './DockerNetworkMembers';
import { DockerNetworks, type NetworkTarget } from './DockerNetworks';
import { DockerBackup, type BackupTarget } from './DockerBackup';
import type { DockerFilesTarget } from '@ivm/shared';
import { DockerContextMenu, type DockerMenuItem } from './DockerContextMenu';
import { DockerForm, type DockerFormTarget } from './DockerForm';
import { useCallback, useEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from 'react';
import type { DockerAction, DockerList, DockerRequest, DockerResourceAction, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import './docker.css';

type Page = DockerList | 'compose' | 'machines';
const sections: Record<Page, [string, string[]]> = {
  machines: ['Máquinas virtuais', []],
  containers: ['Containers', ['Nome', 'Imagem', 'Estado', 'Portas', 'Origem', 'Redes']],
  compose: ['Compose', ['Projeto', 'Container', 'Imagem', 'Estado', 'Portas', 'Redes']],
  services: ['Serviços Swarm', ['Serviço', 'Imagem', 'Modo', 'Réplicas', 'Portas']],
  stacks: ['Stacks', ['Stack', 'Serviços']],
  images: ['Imagens', ['Repositório', 'Tag', 'ID', 'Tamanho', 'Criada']],
  volumes: ['Volumes', ['Volume', 'Driver', 'Escopo']],
  networks: ['Redes', ['Rede', 'Driver', 'Escopo', 'ID']],
};
const workspaceKey = 'ivm.docker.workspace';
function readWorkspace(): { profileId: string; page: Page; machineId?: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(workspaceKey) || '{}');
    return {
      profileId: typeof saved.profileId === 'string' ? saved.profileId : '',
      page: typeof saved.page === 'string' && Object.hasOwn(sections, saved.page) ? saved.page as Page : 'containers',
      ...(typeof saved.machineId === 'string' && (/^[a-f0-9]{64}$/.test(saved.machineId)||isMachineKey(saved.machineId)) ? {machineId:saved.machineId} : {}),
    };
  } catch { return { profileId: '', page: 'containers' }; }
}
function rememberWorkspace(profileId: string, page: Page, machineId?: string) {
  try { localStorage.setItem(workspaceKey, JSON.stringify({ profileId, page, ...(page==='machines'&&machineId?{machineId}:{}) })); }
  catch { /* Preferência de interface; não interfere na conexão. */ }
}
const additions: Partial<Record<Page, [DockerFormTarget['type'], string]>> = {
  machines: ['create', 'Nova máquina'], containers: ['create', 'Criar container'], compose: ['compose', 'Novo projeto'], stacks: ['stack', 'Nova stack'],
  images: ['pull', 'Baixar imagem'], volumes: ['volume', 'Criar volume'], networks: ['network', 'Criar rede'],
};
const verbs = { start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar', remove: 'Remover' };
type BatchAction = DockerAction | 'remove' | 'removeImage' | 'removeVolume' | 'removeNetwork';
const resourceRemoval = { images: 'removeImage', volumes: 'removeVolume', networks: 'removeNetwork' } as const;
const resourceInspection = {
  machines: 'inspectContainer', containers: 'inspectContainer', compose: 'inspectContainer', services: 'inspectService',
  images: 'inspectImage', volumes: 'inspectVolume', networks: 'inspectNetwork',
} as const;
function rowKey(page: Page, row: string[]) {
  // One image can have several repository/tag aliases.
  return JSON.stringify(page === 'images' ? row.slice(0, 3) : [page==='machines'?row[0]:resourceId(page,row)]);
}
function rowName(page: Page, row: string[]) {
  return page === 'images' ? row[0] + ':' + row[1] : ['containers','machines','compose','services'].includes(page) ? row[1] ?? '' : row[0] ?? '';
}
function resourceId(page: Page, row: string[]) {
  return page === 'machines' ? row[9] : page === 'images' ? row[2] : page === 'networks' ? row[3] : row[0];
}
function machineState(state: string | undefined) {
  switch (state) {
    case 'running': return { label:'Em execução', tone:'online' };
    case 'missing': return {label:'Indisponível',tone:'unknown'};
    case 'created': case 'exited': return { label:'Desligada', tone:'offline' };
    case 'paused': return { label:'Pausada', tone:'attention' };
    case 'restarting': return { label:'Reiniciando', tone:'attention' };
    case 'removing': return { label:'Removendo', tone:'attention' };
    case 'dead': return { label:'Falha', tone:'error' };
    default: return { label:'Desconhecido', tone:'unknown' };
  }
}
function MachineIcon({ state }: { state?: string }) {
  return <span className="docker-machine-icon" data-tone={machineState(state).tone} aria-hidden="true"><span /></span>;
}
function canBatch(page: Page, row: string[], action: BatchAction) {
  if (action === 'removeImage') return page === 'images';
  if (action === 'removeVolume') return page === 'volumes';
  if (action === 'removeNetwork') return page === 'networks' && !['bridge','host','none','ingress'].includes(row[0] ?? '');
  if (page !== 'containers' && page !== 'machines' && page !== 'compose') return false;
  if (row[7] || (page==='machines' && row[10]!=='container')) return false; // Swarm tasks are managed by the service.
  if (action === 'remove') return !row[6] && ['created','exited'].includes(row[3] ?? '');
  return action === 'start' ? ['created','exited'].includes(row[3] ?? '') : row[3] === 'running';
}

async function request(input: DockerRequest) {
  if (!window.ivm.docker) throw new Error('Atualize o aplicativo para acessar o Docker.');
  return unwrap(window.ivm.docker(input));
}

async function loadMachines(profileId:string) {
  const response=await request({profileId,action:'containers'});
  let services:string[][]=[],failed=false;
  try{services=(await request({profileId,action:'machineServices'})).rows;}catch{failed=true;}
  return {rows:machineInventory(response.rows,services),tasks:response.rows,failed};
}
const swarmQueryError='Não foi possível consultar os serviços Swarm. As tarefas locais podem ser visualizadas; atualize a lista em um nó manager para administrar os serviços.';
const staleInventoryError='Falha ao atualizar máquinas. Exibindo a última consulta; atualize o inventário para confirmar o estado.';

export function DockerView({ refresh, onServers, onNotice }: {
  refresh: number; onServers: () => void; onNotice: (message: string) => void;
}) {
  const [profiles, setProfiles] = useState<SshProfileDTO[]>([]);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [profilesReady, setProfilesReady] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [profileId, select] = useState(() => readWorkspace().profileId);
  const [page, changePage] = useState<Page>(() => readWorkspace().page);
  const connected = useRef('');
  const [form, openForm] = useState<DockerFormTarget | null>(null);
  const [networkTarget, setNetworkTarget] = useState<NetworkTarget | null>(null);
  const [networkEdit,setNetworkEdit]=useState<{id:string;name:string}|null>(null);
  const [backupTarget, setBackupTarget] = useState<BackupTarget | null>(null);
  const [prefs,setPrefs]=useState<MachinePreferences>(readMachinePreferences);
  const prefsRef=useRef(prefs);
  const [showAllMachines,setShowAllMachines]=useState(false);
  const [localTasks,setLocalTasks]=useState<string[][]>([]);
  const [taskTarget,setTaskTarget]=useState<{name:string;tasks:string[][];serviceId?:string}|null>(null);
  const pins=prefs[profileId]?.pins??[];
  const isPinned=(row:string[])=>pins.some(p=>p.key===row[0]);
  function updatePreference(change:(current:MachinePreferences[string])=>MachinePreferences[string]) {
    const all=prefsRef.current;
    const next={...all,[profileId]:change(all[profileId]??{pins:[],replicas:{}})};
    prefsRef.current=next; setPrefs(next);writeMachinePreferences(next);
  }
  function togglePin(row:string[]) {
    const key=row[0]!,name=row[1]??'',image=row[2]??'';
    if(!isMachineKey(key))return;
    updatePreference(current=>({...current,pins:current.pins.some(p=>p.key===key)?current.pins.filter(p=>p.key!==key):[...current.pins,{key,name,image}]}));
  }
  const [machineTabs,setMachineTabs] = useState<string[]>(()=>readWorkspace().machineId ? [readWorkspace().machineId!] : []);
  const [machine,setMachine] = useState(()=>readWorkspace().machineId ?? '');
  const machineRef = useRef(machine);
  const selectMachine = (id:string) => {
    machineRef.current=id; setMachine(id); clearSelection(); setTaskTarget(null); setDetails(null); showLogs(null); setScale(null); fail('');
    if(id) { const key=JSON.stringify([id]); setChosen(new Set([key])); anchor.current=key; }
    if(connected.current===profileId) rememberWorkspace(profileId,'machines',id);
  };
  const openMachine = (id:string) => {
    if (page!=='machines') navigate('machines');
    setMachineTabs(t=>t.includes(id)?t:[...t,id]); selectMachine(id);
  };

  const add = additions[page];
  const [rows, setRows] = useState<string[][]>([]);
  const [query, filter] = useState('');
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  const operation = useRef(false);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; keys: string[] } | null>(null);
  const menuOrigin = useRef<HTMLElement | null>(null);
  const closeMenu = useCallback(() => { setMenu(null); menuOrigin.current?.focus({ preventScroll: true }); menuOrigin.current = null; }, []);
  const clearSelection = useCallback(() => { setChosen(new Set()); anchor.current = null; setMenu(null); menuOrigin.current = null; }, []);
  const [details, setDetails] = useState<{ name: string; text: string } | null>(null);
  const [error, fail] = useState('');
  const [logs, showLogs] = useState<{ name: string; text: string } | null>(null);
  const [revision, reload] = useState(0);
  const [scale, setScale] = useState<{ row: string[]; value: string } | null>(null);
  const alive = useRef(false);
  const dockerProfiles = profiles.filter(p => catalog.includes(p.id)).sort((a,b) => a.name.localeCompare(b.name, 'pt-BR', { numeric:true }));
  const server = dockerProfiles.find(p => p.id === profileId);
  const container = page === 'containers' || page === 'compose' || page === 'machines';
  const service = page === 'services';

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void unwrap(window.ivm.listSshProfiles()).then(list => {
      if (!cancelled) {
        const saved = readDockerServerCatalog();
        // Migração única: somente o último servidor usado e perfis com máquinas
        // já fixadas/contagem de réplicas lembrada, nunca toda a lista SSH.
        const previous = readWorkspace().profileId;
        const known = [previous, ...Object.entries(prefsRef.current)
          .filter(([, value]) => value.pins.length || Object.keys(value.replicas).length)
          .map(([id]) => id)];
        const ids = [...new Set(saved ?? known)].filter(id => list.some(p => p.id === id));
        setProfiles(list);
        setCatalog(ids);
        setProfilesReady(true);
        if (saved === null || ids.length !== saved.length) {
          try { writeDockerServerCatalog(ids); } catch { /* A lista da sessão continua disponível. */ }
        }
        select(current => ids.includes(current) && list.some(p => p.id === current && p.hostKeyStatus === 'trusted') ? current : '');
      }
    }).catch(e => { if (!cancelled) fail(errorMessage(e)); });
    return () => { cancelled = true; alive.current = false; };
  }, []);

  useEffect(() => {
    if (!server || server.hostKeyStatus !== 'trusted' ) return;
    let cancelled = false;
    clearSelection(); setScale(null); setBusy(true); fail(''); setRows([]);
    setLocalTasks([]);
    const load=async()=>page==='machines'?loadMachines(profileId):
      {rows:(await request({profileId,action:page==='compose'?'containers':page})).rows,tasks:[] as string[][],failed:false};
    void load().then(result => {
      if (!cancelled) {
        setRows(result.rows);setLocalTasks(result.tasks);
        if(result.failed)fail(swarmQueryError);
        connected.current = profileId;
        if(page==='machines'){
          const all=withPinnedMachines(result.rows,prefsRef.current[profileId]?.pins??[]);
          const migrate=(id:string)=>result.tasks.find(r=>r[0]===id)?machineKey(result.tasks.find(r=>r[0]===id)!):id;
          setMachineTabs(t=>[...new Set(t.map(migrate))].filter(id=>all.some(r=>r[0]===id)));
          const next=migrate(machineRef.current);
          machineRef.current=all.some(r=>r[0]===next)?next:'';
          setMachine(machineRef.current);
        }
        rememberWorkspace(profileId, page, machineRef.current);
      }
    }).catch(e => { if (!cancelled) fail(errorMessage(e)); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [profileId, server, page, refresh, revision, clearSelection]);

  useEffect(()=>{
    if(page!=='machines'||!server||server.hostKeyStatus!=='trusted'||busy||acting||form||networkTarget||networkEdit||backupTarget||taskTarget||menu||scale||catalogOpen)return;
    let cancelled=false,inFlight=false;
    const timer=setInterval(()=>{
      if(cancelled||inFlight||operation.current)return;
      inFlight=true;
      void loadMachines(profileId).then(result=>{
        if(cancelled||operation.current)return;
        setRows(result.rows);setLocalTasks(result.tasks);
        fail(current=>result.failed?swarmQueryError:current===swarmQueryError||current===staleInventoryError?'':current);
      }).catch(()=>{if(!cancelled)fail(current=>current||staleInventoryError);}).finally(()=>{inFlight=false;});
    },6000);
    return()=>{cancelled=true;clearInterval(timer);};
  },[page,server,profileId,busy,acting,form,networkTarget,networkEdit,backupTarget,taskTarget,menu,scale,catalogOpen,revision,refresh]);

  function navigate(next: Page, project = '') {
    if (connected.current && connected.current === profileId) rememberWorkspace(profileId, next, machineRef.current);
    clearSelection(); setDetails(null); setScale(null); changePage(next); filter(''); setGroup(project); showLogs(null); fail(''); setShowAllMachines(false); setTaskTarget(null);
    if (next !== page) setRows([]);
  }

  function switchServer(next: string) {
    if (operation.current || acting || (next && !dockerProfiles.some(p => p.id === next))) return;
    connected.current = ''; machineRef.current = ''; setMachine(''); setMachineTabs([]);
    setTaskTarget(null); setBackupTarget(null); setNetworkTarget(null); setNetworkEdit(null); openForm(null);
    select(next); setRows([]); setLocalTasks([]); setBusy(false); navigate(page);
    if (!next) rememberWorkspace('', page);
  }

  function saveCatalog(ids: string[]) {
    if (operation.current || acting) return;
    const next = [...new Set(ids)].filter(id => profiles.some(p => p.id === id));
    writeDockerServerCatalog(next);
    setCatalog(next);
    if (profileId && !next.includes(profileId)) switchServer('');
    else if (readWorkspace().profileId && !next.includes(readWorkspace().profileId)) rememberWorkspace('',page);
    setCatalogOpen(false);
  }

  async function operate(row: string[], action: DockerAction | 'logs' | 'scale') {
    if (!server || operation.current || acting || busy) return;
    const id=resourceId(page,row), name=row[1];
    if (!id || !name) return;
    let replicas: number | undefined;
    const target = name + ' em ' + server.name + ' (' + server.host + ')';
    if (action === 'scale') {
      if (!scale) return;
      const value = scale.value;
      if (!/^\d{1,4}$/.test(value) || Number(value) > 1000) { fail('Informe de 0 a 1000 réplicas.'); return; }
      replicas = Number(value);
      if (!window.confirm('Alterar ' + target + ' para ' + replicas + ' réplicas?' + (replicas === 0 ? '\nTodas as tarefas serão interrompidas.' : ''))) return;
    } else if (action !== 'logs' && !window.confirm(verbs[action] + ' ' + target + '?')) return;
    operation.current = true; setScale(null); setActing(true); showLogs(null); setDetails(null); fail('');
    try {
      const result = await request({ profileId, id, action: action === 'logs' && (service || (page==='machines'&&row[10]==='service')) ? 'serviceLogs' : action, replicas });
      if (!alive.current) return;
      if (action === 'logs') showLogs({ name, text: result.logs || 'Sem registros.' });
      else { reload(n => n + 1); onNotice(action === 'scale' ? 'Alteração de réplicas solicitada para ' + target : 'Operação concluída em ' + target); }
    } catch (e) { if (alive.current) fail(errorMessage(e)); }
    finally { operation.current = false; if (alive.current) setActing(false); }
  }

  const projects = Array.from(new Set(rows.map(r => r[6]).filter((s): s is string => !!s))).sort();
  const inventoryRows=page==='machines'?withPinnedMachines(rows,pins):rows;
  const displayRows=page==='machines'?inventoryRows.filter(r=>r[3]==='running'||isPinned(r)||showAllMachines):rows;
  const visible = displayRows.filter(r => (page !== 'compose' || (r[6] && (!group || r[6] === group))) &&
    (page !== 'machines' || !group || (r[8] ?? '').split(',').map(net => net.trim()).includes(group)) &&
    (page === 'machines' ? (r[1] ?? '').toLowerCase().includes(query.trim().toLowerCase()) : r.some(field => field.toLowerCase().includes(query.trim().toLowerCase()))));
  if (page === 'machines') visible.sort((a,b)=>(a[1]??'').localeCompare(b[1]??'', 'pt-BR', {numeric:true,sensitivity:'base'}));
  const locked = busy || acting;
  const selected = visible.filter(row => chosen.has(rowKey(page, row)));
  const activeMachine = page === 'machines' ? inventoryRows.find(r=>r[0]===machine) : undefined;
  const machineMultiple = page==='machines' && (selected.length>1 || (selected.length===1 && selected[0]?.[0]!==machine));
  const allSelected = visible.length > 0 && selected.length === visible.length;
  const someSelected = selected.length > 0 && !allSelected;

  function pick(row: string[], shift = false, toggle = false) {
    if (locked) return;
    const key = rowKey(page, row);
    const keys = visible.map(r => rowKey(page, r));
    const activeKey = page==='machines' && machine ? JSON.stringify([machine]) : null;
    const lastKey = anchor.current ?? activeKey;
    const previous = lastKey === null ? -1 : keys.indexOf(lastKey);
    if (shift && previous >= 0) {
      const index = keys.indexOf(key);
      const range = keys.slice(Math.min(previous,index), Math.max(previous,index) + 1);
      setChosen(current => new Set(toggle ? [...current, ...range] : range));
      return;
    }
    anchor.current = key;
    setChosen(current => {
      if (!toggle) return new Set([key]);
      const next = new Set(current.size===0 && activeKey && keys.includes(activeKey) ? [activeKey] : current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function selectAll() {
    if (locked) return;
    setChosen(new Set(visible.map(row => rowKey(page,row))));
    anchor.current = visible[0] ? rowKey(page,visible[0]) : null;
  }
  function openContext(row: string[], origin: HTMLElement, x: number, y: number) {
    if (locked) return;
    const key = rowKey(page,row);
    const keys = chosen.has(key) ? selected.map(r => rowKey(page,r)) : [key];
    if (!chosen.has(key)) pick(row);
    menuOrigin.current = origin;
    setMenu({ x, y, keys });
  }
  function context(event: MouseEvent<HTMLTableRowElement>, row: string[]) {
    event.preventDefault();
    openContext(row,event.currentTarget,event.clientX,event.clientY);
  }
  function tableKey(event: KeyboardEvent<HTMLElement>) {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement || locked) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); selectAll(); }
    if (event.key === 'Escape') clearSelection();
    if(event.altKey||event.ctrlKey||event.metaKey||event.defaultPrevented)return;
    moveSelection(event);
  }
  function moveSelection(event:KeyboardEvent<HTMLElement>) {
    const key=(event.target as HTMLElement).closest('[data-docker-row]')?.getAttribute('data-docker-row')??anchor.current;
    const current=visible.findIndex(row=>rowKey(page,row)===key);
    const next=listIndex(event.key,current,visible.length);
    if(next===undefined)return;
    event.preventDefault();
    const row=visible[next]!;
    if(page==='machines'&&!event.shiftKey)selectMachine(row[0]!);
    else pick(row,event.shiftKey);
    focusItem(keyedItem(event.currentTarget,'data-docker-row',rowKey(page,row)));
  }
  function availableBatch(targets: string[][]): { action: BatchAction; label: string }[] {
    const actions: BatchAction[] = container ? ['start','stop','restart','remove']
      : page in resourceRemoval ? [resourceRemoval[page as keyof typeof resourceRemoval]] : [];
    return actions.filter(action => targets.length > 0 && targets.every(row => canBatch(page,row,action))).map(action => ({
      action, label: action in verbs ? verbs[action as keyof typeof verbs] : 'Remover',
    }));
  }

  async function batch(targets: string[][], action: BatchAction, label: string) {
    if (!server || locked || operation.current || !targets.length || !targets.every(row => canBatch(page,row,action))) return;
    // Tags sharing an image ID are a single resource for inspect/remove.
    const unique = Array.from(new Map(targets.map(row => [resourceId(page,row),row])).values());
    const names = targets.map(row => rowName(page,row));
    const warning = action === 'removeVolume' ? '\nOs dados dos volumes selecionados serão excluídos permanentemente. O Docker recusará volumes em uso.'
      : action === 'remove' ? '\nA camada gravável será descartada. Os volumes serão mantidos.'
        : action === 'removeImage' || action === 'removeNetwork' ? '\nO Docker recusará recursos em uso.' : '';
    if (!window.confirm(label + ' ' + unique.length + ' recurso(s) em ' + server.name + ' (' + server.host + ')?\n' +
      names.slice(0,20).join('\n') + (names.length > 20 ? '\n… e mais ' + (names.length - 20) + ' item(ns)' : '') + warning)) return;
    operation.current = true; setActing(true); setScale(null); showLogs(null); setDetails(null); fail('');
    const failures: string[] = [];
    let completed = 0;
    try {
      for (const row of unique) {
        if (!alive.current) break;
        try {
          await request({ profileId, id: resourceId(page,row), action, ...(action === 'remove' ? { spec: { name: rowName(page,row) } } : {}) });
          completed++;
        } catch (e) { failures.push(rowName(page,row) + ' · ' + errorMessage(e)); }
      }
      if (alive.current) {
        reload(n => n + 1);
        // Keep the batch report visible across the reload.
        onNotice(label + ': ' + completed + '/' + unique.length + ' concluído(s).' + (failures.length ? ' Falhas: ' + failures.join(' | ') : ''));
        if (failures.length) setDetails({ name: 'Resultado da operação', text: failures.join('\n') });
      }
    } finally { operation.current = false; if (alive.current) setActing(false); }
  }

  async function inspect(row: string[]) {
    if (!server || locked || operation.current || page === 'stacks' || !resourceId(page,row)) return;
    operation.current = true; setActing(true); showLogs(null); setDetails(null); fail('');
    try {
      const result = await request({ profileId, id: resourceId(page,row), action: (page==='machines'&&row[10]==='service'?'inspectService':resourceInspection[page]) as DockerResourceAction });
      if (alive.current) {
        let content = result.logs;
        try { content = JSON.stringify(JSON.parse(content), null, 2); } catch { /* Exibe a resposta original. */ }
        setDetails({ name: rowName(page,row), text: content || 'Sem informações.' });
      }
    } catch (e) { if (alive.current) fail(errorMessage(e)); }
    finally { operation.current = false; if (alive.current) setActing(false); }
  }
  async function copy(text: string) {
    try { await unwrap(window.ivm.writeClipboard(text)); onNotice('Copiado para a área de transferência.'); }
    catch (e) { fail(errorMessage(e)); }
  }

  function servicePowerPlan(row:string[],power: DockerAction) {
    if(row[10]!=='service'||!row[9])return;
    const replica=replicasOf(row[12]), mode=row[11];
    if(mode==='replicated'&&replica){
      const expected=replica[1];
      if(power==='start'&&expected!==0||power!=='start'&&expected===0)return;
      const restore=prefsRef.current[profileId]?.replicas[row[0]!]??1;
      return {expected,desired:power==='start'?restore:power==='stop'?0:undefined};
    }
    if(mode==='global'&&power==='restart')return {expected:undefined,desired:undefined};
  }
  async function applyServicePower(row:string[],power:DockerAction,plan:NonNullable<ReturnType<typeof servicePowerPlan>>) {
    await request({profileId,id:row[9],action:'servicePower',spec:{name:row[1]??'',power,expectedReplicas:plan.expected,desiredReplicas:plan.desired}});
    if(power==='stop'&&plan.expected&&plan.expected<=1000)
      updatePreference(current=>({...current,replicas:{...current.replicas,[row[0]!]:plan.expected!}}));
  }
  async function servicePower(row:string[],power:DockerAction) {
    if(!server||locked||operation.current)return;
    const plan=servicePowerPlan(row,power);
    if(!plan)return;
    const message=power==='start'?'Iniciar '+row[1]+' com '+plan.desired+' réplica(s)?':power==='stop'?'Parar todas as réplicas de '+row[1]+'?\nO Swarm será escalado para zero.': 'Reiniciar as tarefas de '+row[1]+' usando a atualização do Swarm?';
    if(!window.confirm(message+'\nServidor: '+server.name+' ('+server.host+')'))return;
    operation.current=true;setActing(true);setDetails(null);showLogs(null);fail('');
    try {
      await applyServicePower(row,power,plan);
      if(alive.current){reload(n=>n+1);onNotice('Alteração solicitada ao Swarm. Atualize para acompanhar as réplicas.');}
    }catch(e){if(alive.current)fail(errorMessage(e));}
    finally{operation.current=false;if(alive.current)setActing(false);}
  }
  async function stackPower(name:string,power:DockerAction) {
    if(!server||locked||operation.current)return;
    operation.current=true;setActing(true);setDetails(null);showLogs(null);fail('');
    try{
      const response=await request({profileId,id:name,action:'stackServices'});
      if(!alive.current)return;
      const services=machineInventory([],response.rows);
      const plans=services.flatMap(row=>{const plan=servicePowerPlan(row,power);return plan?[{row,plan}]:[];});
      if(!plans.length){onNotice('Nenhum serviço da stack está apto para '+verbs[power].toLowerCase()+'.');return;}
      const skipped=services.length-plans.length;
      const lines=plans.map(({row,plan})=>row[1]+(power==='start'?' · '+plan.desired+' réplica(s)':''));
      if(!window.confirm(verbs[power]+' '+plans.length+' serviço(s) da stack '+name+' em '+server.name+'?\n'+lines.slice(0,20).join('\n')+
        (lines.length>20?'\n… e mais '+(lines.length-20):'')+(skipped?'\n'+skipped+' serviço(s) já no estado desejado ou incompatíveis serão ignorados.':'')+
        (power==='stop'?'\nAs réplicas serão escaladas para zero, sem remover serviços, volumes nem redes.':'')))return;
      const failures:string[]=[];let completed=0;
      for(const {row,plan} of plans){
        if(!alive.current)break;
        try{await applyServicePower(row,power,plan);completed++;}
        catch(e){failures.push(row[1]+' · '+errorMessage(e));}
      }
      if(alive.current){reload(n=>n+1);onNotice(verbs[power]+': '+completed+'/'+plans.length+' serviço(s) solicitado(s).'+(skipped?' '+skipped+' ignorado(s).':'')+(failures.length?' Falhas: '+failures.join(' | '):''));
        if(failures.length)setDetails({name:'Resultado da stack',text:failures.join('\n')});}
    }catch(e){if(alive.current)fail(errorMessage(e));}
    finally{operation.current=false;if(alive.current)setActing(false);}
  }
  function powerItems(row:string[]):DockerMenuItem[] {
    return (['start','stop','restart'] as DockerAction[]).filter(power=>servicePowerPlan(row,power)).map(power=>({label:verbs[power],run:()=>void servicePower(row,power)}));
  }
  function openFiles(target: DockerFilesTarget) {
    if (!server || !window.ivm.openDockerFilesWindow) { fail('Atualize o aplicativo para abrir os arquivos Docker em uma janela independente.'); return; }
    void unwrap(window.ivm.openDockerFilesWindow({ profileId: server.id, target })).catch(e => fail(errorMessage(e)));
  }
  function openServiceFiles(row:string[]) {
    const tasks=localTasks.filter(t=>t[7]===row[7]&&t[3]==='running');
    if(tasks.length===1&&tasks[0]?.[0])openFiles({id:tasks[0][0],name:tasks[0][1]??row[1]??'',kind:'container',running:true});
    else if(tasks.length>1)setTaskTarget({name:row[1]??'',tasks,...(row[10]==='service'&&row[9]?{serviceId:row[9]}:{})});
    else if(row[10]==='service'&&row[9])openFiles({id:row[9],name:row[1]??'',kind:'service'});
  }

  async function openSwarmFiles(id:string,name:string) {
    if(!server||locked||operation.current)return;
    operation.current=true;setActing(true);fail('');
    try {
      // Lista tarefas locais completas; em outro nó ou serviço parado, abre as montagens persistentes.
      let tasks:string[][]=[];
      try{tasks=(await request({profileId,action:'containers'})).rows.filter(t=>t[7]===name&&t[3]==='running'&&/^[a-f0-9]{64}$/.test(t[0]??''));}catch{/* Serviço ainda pode ter volumes acessíveis. */}
      if(!alive.current)return;
      if(tasks.length===1&&tasks[0]?.[0])openFiles({id:tasks[0][0],name:tasks[0][1]??name,kind:'container',running:true});
      else if(tasks.length>1)setTaskTarget({name,tasks,serviceId:id});
      else openFiles({id,name,kind:'service'});
    } finally{operation.current=false;if(alive.current)setActing(false);}
  }

  function singleActions(row: string[]): DockerMenuItem[] {
    const [, name, , state, status, , project, swarm] = row;
    const id=resourceId(page,row);
    const items: DockerMenuItem[] = [];
    if(page==='machines'){
      items.push({label:isPinned(row)?'Desafixar':'Fixar na lista',run:()=>togglePin(row)});
      if(row[10]==='missing')return items;
      items.push({label:'Abrir máquina',run:()=>openMachine(row[0]!)});
      if(row[10]==='service'||row[10]==='worker'){
        const tasks=localTasks.filter(t=>t[7]===swarm&&t[3]==='running');
        if(tasks.length||row[10]==='service')items.push({label:'Arquivos',run:()=>openServiceFiles(row)});
        if(row[10]==='service'&&id){
          items.push(...powerItems(row));
          items.push({label:'Gerenciar redes',run:()=>setNetworkTarget({id,name:name??'',kind:'service'})},
            {label:'Backup',run:()=>setBackupTarget({id,name:name??'',host:false,service:true})},
            {label:'Logs',run:()=>void operate(row,'logs')},
            {label:'Ver serviço',run:()=>{navigate('services');filter(name??'');}});
        }
        return items;
      }
    }
    if (container && id && name) {
      if(page!=='machines')items.push({label:'Abrir máquina',run:()=>openMachine(machineKey(row))});
      items.push({label:'Arquivos',run:()=>openFiles({id,name,kind:'container',running:state==='running'})});
      if(!swarm) {
        items.push({label:'Gerenciar redes',run:()=>setNetworkTarget({id,name,kind:'container'})});
        items.push({label:'Backup',run:()=>setBackupTarget({id,name,host:false})});
      }
    }
    if(service && id && name) {
      const normalized=machineInventory([], [row])[0];
      if(normalized)items.push(...powerItems(normalized));
      items.push({label:'Abrir máquina',run:()=>openMachine('swarm:'+name)},{label:'Arquivos',run:()=>void openSwarmFiles(id,name)},
        {label:'Gerenciar redes',run:()=>setNetworkTarget({id,name,kind:'service'})});
    }
    if(page==='volumes'&&id)items.push({label:'Arquivos',run:()=>openFiles({id,name:id,kind:'volume'})});
    if(page==='images'&&id&&name)items.push({label:'Arquivos',run:()=>openFiles({id,name:rowName(page,row),kind:'image'})});
    if (container || service) items.push({ label: 'Logs', run: () => void operate(row,'logs') });
    if (container && !swarm && !project) items.push({ label: 'Editar', run: () => openForm({ type:'edit', id, name }) });
    if (container && !swarm && project) items.push({ label: 'Editar YAML', run: () => openForm({ type:'compose', name:project }) });
    if (container && swarm) items.push({ label:'Ver serviço', run: () => { navigate('services'); filter(swarm); } });
    if (service && state === 'replicated') items.push({ label:'Escalar', run: () => setScale({ row, value:status?.split('/')[1] ?? '' }) });
    if (page === 'stacks' && id) items.push(...(['start','stop','restart'] as DockerAction[]).map(power=>({label:verbs[power],run:()=>void stackPower(id,power)})), { label:'Editar YAML', run: () => openForm({ type:'stack', name:id }) },
      { label:'Ver serviços', run: () => { navigate('services'); filter(id + '_'); } });
    if(page === 'networks' && row[0] && id) items.push({label:'Editar',run:()=>setNetworkEdit({id,name:row[0]!})},{label:'Ver máquinas',run:()=>{selectMachine(''); navigate('machines',row[0]!);}});
    if (page === 'images' && id && name && id !== '<none>' && name !== '<none>')
      items.push({ label:'Baixar novamente', run: () => openForm({ type:'pull', name:id + ':' + name }) });
    for (const {action,label} of availableBatch([row])) items.push({ label, danger:action.startsWith('remove'),
      run: () => action === 'remove' ? openForm({type:'remove',id,name}) : action in verbs
        ? void operate(row,action as DockerAction) : void batch([row],action,label) });
    return items;
  }
  function contextItems(targets: string[][]): DockerMenuItem[] {
    if (targets.length === 1 && targets[0]) {
      const row = targets[0];
      return [...singleActions(row).filter(item=>!(page==='machines'&&row[0]===machine&&item.label==='Abrir máquina')),
        ...(page !== 'stacks' && resourceId(page,row) ? [{ label:'Inspecionar', run: () => void inspect(row) }] : []),
        { label:'Copiar nome', run: () => void copy(rowName(page,row)) },
        ...(resourceId(page,row) && resourceId(page,row) !== rowName(page,row) ? [{ label:'Copiar ID', run: () => void copy(resourceId(page,row) ?? '') }] : []),
        { label:'Copiar informações', run: () => void copy(row.join('\t')) },
      ];
    }
    return [...availableBatch(targets).map(({action,label}) => ({
      label: label + ' selecionados', danger:action.startsWith('remove'), run: () => void batch(targets,action,label),
    })), { label:'Copiar selecionados', run: () => void copy(targets.map(row => row.join('\t')).join('\n')) }];
  }
  const menuRows = menu ? (page==='machines'?inventoryRows:visible).filter(row => menu.keys.includes(rowKey(page,row))) : [];
  return <section className="docker-panel" aria-label="Gerenciador Docker">
    <header><h2>Docker</h2>
      <select aria-label="Servidor Docker" value={profileId} disabled={acting || !profilesReady || !dockerProfiles.length}
        onChange={e => switchServer(e.target.value)}>
        <option value="">{dockerProfiles.length ? 'Selecionar servidor Docker' : 'Nenhum servidor Docker adicionado'}</option>
        {dockerProfiles.map(p => <option key={p.id} value={p.id}>{p.name} · {p.username}@{p.host}:{p.port}</option>)}
      </select>
      <button type="button" disabled={acting || !profilesReady} onClick={()=>{closeMenu();setCatalogOpen(true);}}>
        {dockerProfiles.length ? 'Gerenciar servidores Docker' : '＋ Adicionar servidor Docker'}
      </button>
      <button disabled={!server || server.hostKeyStatus!=='trusted' || acting} onClick={()=>server&&setBackupTarget({name:server.name,host:true})}>Backup do servidor</button>
    </header>
    {catalogOpen && <DockerServerCatalog profiles={profiles} selectedIds={catalog} close={()=>setCatalogOpen(false)}
      save={saveCatalog} onServers={onServers}/>}
    <div className="docker-pages">
      {(Object.keys(sections) as Page[]).map(k => <button key={k} disabled={acting} aria-pressed={page === k}
        onClick={() => navigate(k)}>{sections[k][0]}</button>)}
    </div>
    {error && <div role="alert">{error}</div>}
    {!server ? <div className="docker-server-empty">
        <p>{!profilesReady ? (error ? 'Não foi possível carregar as conexões SSH.' : 'Carregando servidores…')
          : dockerProfiles.length ? 'Selecione um servidor Docker para começar.' : 'Adicione os servidores que deseja gerenciar no Docker.'}</p>
      </div>
      : server.hostKeyStatus !== 'trusted' ? <p>Confirme a chave SSH em <button type="button" onClick={onServers}>Servidores SSH</button> antes de conectar.</p>
      : <>
        {networkEdit && <DockerNetworkMembers network={networkEdit} server={server.name} profileId={profileId} send={request}
          close={()=>setNetworkEdit(null)} onChanged={()=>{reload(n=>n+1);onNotice('Rede atualizada.');}}/>}
        {networkTarget && <DockerNetworks target={networkTarget} server={server.name} profileId={profileId} send={request}
          close={()=>setNetworkTarget(null)} onChanged={()=>{reload(n=>n+1);onNotice('Redes atualizadas.');}}/>}
        {taskTarget && <div className="docker-task-chooser" role="dialog" aria-modal="false" aria-label={'Selecionar tarefa de '+taskTarget.name}>
          <strong>Arquivos de {taskTarget.name}</strong><p>Escolha a réplica em execução neste servidor.</p>
          {taskTarget.tasks.map(t=><button key={t[0]} disabled={locked} onClick={()=>{openFiles({id:t[0]!,name:t[1]??taskTarget.name,kind:'container',running:true});setTaskTarget(null);}}>{t[1]}</button>)}
          {taskTarget.serviceId&&<button onClick={()=>{openFiles({id:taskTarget.serviceId!,name:taskTarget.name,kind:'service'});setTaskTarget(null);}}>Volumes do serviço</button>}
          <button onClick={()=>setTaskTarget(null)}>Cancelar</button>
        </div>}
        {backupTarget && <DockerBackup target={backupTarget} server={server.name} profileId={profileId} send={request} close={()=>setBackupTarget(null)}/>}
        {form && <DockerForm target={form} server={server.name + ' · ' + server.host} profileId={profileId} send={request}
          close={message => { openForm(null); if (message) { onNotice(message); reload(n => n + 1); } }} />}
        {page==='machines' && <div className="docker-machine-tabs" aria-label="Máquinas abertas">
          <button aria-pressed={!machine} disabled={acting} onClick={()=>selectMachine('')}>Todas as máquinas</button>
          {machineTabs.map(id=>{const row=inventoryRows.find(r=>r[0]===id);if(!row)return null;return <span key={id} className="docker-machine-tab">
            <button aria-pressed={machine===id} disabled={acting} onClick={()=>selectMachine(id)}>{row[1]}</button>
            <button aria-label={'Fechar máquina '+row[1]} disabled={acting} onClick={()=>{setMachineTabs(t=>t.filter(x=>x!==id));if(machine===id)selectMachine('');}}>×</button>
          </span>;})}
        </div>}
        {page!=='machines' && <div className="docker-filter">
          {add && <button className="docker-add" disabled={locked} onClick={() => openForm({ type: add[0] })}>＋ {add[1]}</button>}
          <input type="search" placeholder="Filtrar por nome, imagem ou ID" aria-label="Filtrar Docker" value={query} onChange={e => { clearSelection(); filter(e.target.value); }} />
          {page === 'compose' && <select value={group} aria-label="Projeto Compose" onChange={e => { clearSelection(); setGroup(e.target.value); }}>
            <option value="">Todos os projetos</option>{projects.map(p => <option key={p}>{p}</option>)}
          </select>}
          <span role="status">{acting ? 'Executando…' : busy ? 'Consultando…' : visible.length + ' de ' + rows.length}</span>
          <button disabled={locked} onClick={() => reload(n => n + 1)}>Recarregar</button>
        </div>}
        {selected.length > 0 && (page!=='machines' || machineMultiple || selected[0]?.[0]!==machine) && <div className="docker-selection" role="toolbar" aria-label="Ações da seleção">
          <strong>{selected.length} selecionado(s)</strong>
          {availableBatch(selected).map(({action,label}) => <button key={action} type="button" disabled={locked}
            className={action.startsWith('remove') ? 'docker-danger' : undefined} onClick={() => void batch(selected,action,label)}>{label} selecionados</button>)}
          <button type="button" onClick={() => void copy(selected.map(row => row.join('\t')).join('\n'))}>Copiar selecionados</button>
          <button type="button" onClick={clearSelection}>Limpar seleção</button>
        </div>}
        {details && <div className="docker-logs"><button onClick={() => setDetails(null)}>Fechar informações</button>
          <strong>{details.name}</strong><pre>{details.text}</pre></div>}
        {scale && <form className="docker-filter" onSubmit={e => { e.preventDefault(); void operate(scale.row, 'scale'); }}>
          <label>Réplicas de {scale.row[1]} <input type="number" required min={0} max={1000} value={scale.value}
            onChange={e => setScale({ ...scale, value: e.target.value })} /></label>
          <button disabled={locked}>Aplicar</button>
          <button type="button" onClick={() => setScale(null)}>Cancelar</button>
        </form>}
        {logs && <div className="docker-logs"><button onClick={() => showLogs(null)}>Fechar logs</button>
          <strong>{logs.name} · últimas 150 linhas</strong><pre>{logs.text}</pre></div>}
        {page==='machines' && <div className="docker-machine-workspace">
          <aside className="docker-machine-inventory" aria-label="Inventário de máquinas">
            <div className="docker-machine-inventory-tools">
              <div className="docker-machine-inventory-heading"><strong>Máquinas</strong><span>{displayRows.length}</span>
                <button type="button" disabled={locked} aria-label="Atualizar máquinas" title="Atualizar máquinas" onClick={()=>reload(n=>n+1)}>↻</button></div>
              <input type="search" aria-label="Buscar máquina" placeholder="Buscar máquina" value={query} onChange={e=>{clearSelection();filter(e.target.value);}} />
              <button type="button" className="docker-machine-add-existing" aria-pressed={showAllMachines} disabled={locked} onClick={()=>{clearSelection();setShowAllMachines(v=>!v);}}>{showAllMachines?'Ocultar desligadas':'＋ Adicionar existente'}</button>
              {group && <button type="button" className="docker-machine-network-filter" onClick={()=>{clearSelection();setGroup('');}}>Rede: {group} ×</button>}
            </div>
            <div className="docker-machine-list" aria-label="Lista de máquinas" tabIndex={0} onScroll={()=>{if(menu)closeMenu();}} onKeyDown={e=>{
              if (locked) return;
              // Ctrl+A também funciona com foco em uma das máquinas.
              if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a') {e.preventDefault();selectAll();}
              if(e.key==='Escape')clearSelection();
              if(!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.defaultPrevented)moveSelection(e);
            }}>
              {busy ? <p role="status">Consultando…</p> : !visible.length ? <p>{displayRows.length?'Nenhuma máquina encontrada.':'Nenhuma máquina em execução ou fixada.'}</p> :
                visible.map(row=>{
                  const id=row[0]!, name=row[1]??id, state=machineState(row[3]);
                  const checked=chosen.has(rowKey(page,row)) || (chosen.size===0&&machine===id);
                  return <button key={id} type="button" className="docker-machine-item" data-docker-row={rowKey(page,row)} aria-label={'Máquina '+name+' — '+state.label}
                    aria-pressed={checked} data-active={machine===id} disabled={locked}
                    onClick={e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)pick(row,e.shiftKey,e.ctrlKey||e.metaKey);else openMachine(id);}}
                    onContextMenu={e=>{e.preventDefault();openContext(row,e.currentTarget,e.clientX,e.clientY);}}
                    onKeyDown={e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();const box=e.currentTarget.getBoundingClientRect();openContext(row,e.currentTarget,box.left+20,box.bottom);}}}>
                    <MachineIcon state={row[3]} />
                    <span className="docker-machine-item-name"><strong title={name}>{name}</strong><small data-tone={state.tone}>{state.label}</small></span>{isPinned(row)&&<span className="docker-machine-pinned" title="Fixada" aria-label="Fixada">★</span>}
                  </button>;
                })}
            </div>
            <div className="docker-machine-inventory-footer">
              <button type="button" className="docker-add" disabled={locked} onClick={()=>openForm({type:'create'})}>＋ Nova máquina</button>
              <small>{rows.filter(r=>r[3]==='running').length} em execução · {pins.length} fixada(s)</small>
            </div>
          </aside>
          <section className="docker-machine-content" aria-label="Visão da máquina">
            {machineMultiple ? <div className="docker-machine-empty"><strong>{selected.length} {selected.length===1?'máquina selecionada':'máquinas selecionadas'}</strong>
              <p>Use as ações da seleção ou o menu do botão direito.</p></div>
              : activeMachine ? (()=>{
                const row=activeMachine, name=row[1]??'', state=machineState(row[3]);
                const actions=singleActions(row).filter(item=>['Iniciar','Parar','Reiniciar','Arquivos','Gerenciar redes','Backup','Ver serviço','Fixar na lista','Desafixar'].includes(item.label));
                const primary=actions.filter(item=>['Iniciar','Parar','Reiniciar'].includes(item.label));
                const secondary=actions.filter(item=>!primary.includes(item));
                return <div className="docker-machine-detail">
                  <header className="docker-machine-hero"><MachineIcon state={row[3]} />
                    <div><h2>{name}</h2><span className="docker-machine-state" data-tone={state.tone}>{state.label}</span></div></header>
                  <div className="docker-machine-toolbar" role="toolbar" aria-label={'Ações de '+name}>
                    {primary.map(item=><button key={item.label} type="button" disabled={locked} className={item.label==='Iniciar'?'docker-machine-power':undefined}
                      onClick={item.run}>{item.label}</button>)}
                    {secondary.map(item=><button key={item.label} type="button" disabled={locked} onClick={item.run}>{item.label==='Gerenciar redes'?'Redes':item.label}</button>)}
                    <button type="button" disabled={locked} aria-label={'Mais ações de '+name} onClick={e=>{
                      const box=e.currentTarget.getBoundingClientRect();
                      // O menu da máquina ativa é sempre individual, mesmo que exista uma seleção na lista.
                      clearSelection();pick(row);menuOrigin.current=e.currentTarget;setMenu({x:box.left,y:box.bottom,keys:[rowKey(page,row)]});
                    }}>⋯ Mais ações</button>
                  </div>
                  {row[10]==='service' && <p className="docker-machine-hint">{row[11]==='global'?'Serviço global: o Swarm mantém uma tarefa por nó elegível; não há escala para zero.': 'As ações de energia e redes afetam o serviço, não uma tarefa individual.'}{!localTasks.some(t=>t[7]===row[7]&&t[3]==='running')?' Nenhuma réplica local em execução; consulte os volumes persistentes do serviço neste nó.':''}</p>}
                  {row[10]==='worker' && <p className="docker-machine-hint">Conecte-se a um nó manager para iniciar, parar, reiniciar, editar redes ou fazer backup deste serviço. Os arquivos das tarefas locais estão disponíveis.</p>}
                  {row[10]==='missing' && <p className="docker-machine-hint">Esta máquina está fixada, mas não foi encontrada neste servidor. Reaparecerá quando o recurso voltar a existir.</p>}
                  <dl className="docker-machine-info">
                    {row[10]==='service'&&<><dt>Réplicas</dt><dd>{row[12]||'—'}</dd></>}
                    <dt>Imagem</dt><dd>{row[2]||'—'}</dd>
                    <dt>Redes</dt><dd>{row[8]||(row[10]==='service'?'Consultar em Redes':'—')}</dd>
                    <dt>Portas</dt><dd>{row[5]||'—'}</dd>
                    <dt>Origem</dt><dd>{row[7]?'Swarm · '+row[7]:row[6]||'Individual'}</dd>
                  </dl>
                </div>;
              })() : <div className="docker-machine-empty">
                <MachineIcon />
                <strong>{rows.length?'Selecione uma máquina':'Inventário de máquinas'}</strong>
                <p>{busy?'Aguarde a consulta ao servidor.':rows.length?'Escolha uma máquina na lista para gerenciá-la.':'Crie uma máquina ou atualize o inventário.'}</p>
              </div>}
          </section>
        </div>}
        {page!=='machines' && !locked && !error && !visible.length && <p>Nenhum item encontrado.</p>}
        {page!=='machines' && !!visible.length && <div className="docker-table" tabIndex={0} onKeyDown={tableKey} onScroll={() => { if (menu) closeMenu(); }}>
          <table>
          <thead><tr><th className="docker-check"><input type="checkbox" aria-label="Selecionar todos os itens visíveis"
            ref={el => { if (el) el.indeterminate = someSelected; }} disabled={locked} checked={allSelected}
            onChange={() => allSelected ? clearSelection() : selectAll()} /></th>
            {sections[page][1].map(h => <th key={h}>{h}</th>)}<th>Ações</th></tr></thead>
          <tbody>{visible.map(r => {
            const [id, name, image, state, status, ports, project, swarm, networkNames] = r;
            const cells = page === 'compose' ? [project, name, image, status, ports, networkNames]
              : container ? [name, image, status, ports, swarm ? 'Swarm · ' + swarm : project || 'Individual', networkNames]
              : service ? r.slice(1) : r;
            const key = rowKey(page,r);
            const checked = chosen.has(key);
            const actions = singleActions(r);
            return <tr key={key} data-docker-row={key} tabIndex={0} aria-selected={checked} className={checked ? 'docker-selected' : undefined}
              onClick={e => {
                if ((e.target as HTMLElement).closest('button,input')) return;
                e.currentTarget.focus({preventScroll:true});
                pick(r,e.shiftKey,e.ctrlKey || e.metaKey);
              }} onContextMenu={e => context(e,r)}
              onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                  e.preventDefault(); const box = e.currentTarget.getBoundingClientRect();
                  openContext(r,e.currentTarget,box.left + 24,box.top + 20);
                } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); pick(r,e.shiftKey,true); }
              }}>
              <td className="docker-check"><input type="checkbox" aria-label={'Selecionar ' + rowName(page,r)} checked={checked} disabled={locked}
                onClick={e => e.stopPropagation()} onChange={() => pick(r,false,true)} /></td>
              {cells.map((cell, j) => <td key={j} title={container && cell === name ? id : cell}>
                {container && cell === status && <i data-state={state} />}{cell || '—'}</td>)}
              <td><div className="docker-actions">
                {actions.map(item => <button type="button" key={item.label} className={item.danger ? 'docker-danger' : undefined}
                  disabled={locked} onClick={item.run}>{item.label}</button>)}
                <button type="button" disabled={locked} title="Mais ações" aria-label={'Mais ações de ' + rowName(page,r)}
                  onClick={e => { const box = e.currentTarget.getBoundingClientRect();
                    openContext(r,e.currentTarget,box.left,box.bottom); }}>⋯</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table></div>}
        {menu && menuRows.length > 0 && !locked && <DockerContextMenu x={menu.x} y={menu.y}
          title={menuRows.length === 1 ? rowName(page,menuRows[0]!) : menuRows.length + ' itens selecionados'}
          close={closeMenu} items={contextItems(menuRows)} />}
      </>}
  </section>;
}
