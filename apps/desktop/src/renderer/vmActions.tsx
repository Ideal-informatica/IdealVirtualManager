import { useState, type ReactNode } from 'react';
import { isUsable, type PowerAction } from '@ivm/core';
import type { ConnectionInventoryDTO as Entry, VmDTO } from '@ivm/shared';
import { errorMessage, unwrap } from './api';
import { ConfirmDialog, type MenuItem } from './components';
import { POWER_LABELS } from './labels';
import { RenameVmDialog } from './views/RenameVmDialog';
import { EditVmDialog } from './views/EditVmDialog';
import { SnapshotsDialog } from './views/SnapshotsDialog';
import { VmIconButton, type VmIconName } from './vm-icons';

type Action = { action: PowerAction; cap: 'powerOn' | 'shutdownGuest' | 'powerOffForced' | 'reboot' | 'suspend'; label: string; when: VmDTO['powerState'][]; danger?: boolean; verb: string; impact: string };

export const ACTIONS: Action[] = [
  { action: 'power_on', cap: 'powerOn', label: 'Ligar', when: ['off', 'suspended'], verb: 'Ligar', impact: 'A VM será ligada.' },
  { action: 'shutdown_guest', cap: 'shutdownGuest', label: 'Desligar', when: ['on'], verb: 'Desligar', impact: 'Pede ao sistema convidado para desligar (requer VMware Tools).' },
  { action: 'reboot', cap: 'reboot', label: 'Reiniciar', when: ['on'], verb: 'Reiniciar', impact: 'Pede ao sistema convidado para reiniciar (requer VMware Tools).' },
  { action: 'suspend', cap: 'suspend', label: 'Suspender', when: ['on'], verb: 'Suspender', impact: 'O estado da VM será salvo e ela será suspensa.' },
  { action: 'power_off_forced', cap: 'powerOffForced', label: 'Forçar desligamento', when: ['on', 'suspended'], danger: true, verb: 'Forçar desligamento', impact: 'Equivale a tirar o cabo da tomada: pode causar perda de dados e corromper o sistema de arquivos.' },
];

const powerIcons:Record<PowerAction,VmIconName>={power_on:'play',shutdown_guest:'power',reboot:'restart',suspend:'pause',power_off_forced:'stop'};
type RemoveMode='unregister'|'destroy';
interface Deps { onChanged: () => Promise<void> | void; onError: (m: string | null) => void; onNotice: (m: string) => void }

const copy = async (text: string, onNotice: (m: string) => void, onError: (m: string | null) => void) => {
  try { await navigator.clipboard.writeText(text); onNotice(`Copiado: ${text}`); } catch { onError('Não foi possível copiar para a área de transferência.'); }
};

/** Ações de VM compartilhadas por tabela, árvore, menu de botão direito e página da VM (um só lugar de confirmações). */
export function useVmActions({ onChanged, onError, onNotice }: Deps) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ entry: Entry; vm: VmDTO; a: Action } | null>(null);
  const [snap, setSnap] = useState<{ entry: Entry; vm: VmDTO } | null>(null);
  const [rename,setRename]=useState<{entry:Entry;vm:VmDTO}|null>(null);
  const [removal,setRemoval]=useState<{entry:Entry;vm:VmDTO;mode:RemoveMode}|null>(null);
  const [edit, setEdit] = useState<{ entry: Entry; vm: VmDTO } | null>(null);

  const power = async (entry: Entry, vm: VmDTO, a: Action) => {
    setBusy(true); onError(null);
    try {
      const r = await unwrap(window.ivm.powerAction({ connectionId: entry.connection.id, vmId: vm.id, action: a.action, confirmed: a.action !== 'power_on' }));
      onNotice(`${vm.name}: ${r.message}`);
      await onChanged();
    } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  };
  const trigger = (entry: Entry, vm: VmDTO, a: Action) => (a.action === 'power_on' ? void power(entry, vm, a) : setConfirm({ entry, vm, a }));
  const available = (entry: Entry, vm: VmDTO) => (entry.capabilities ? ACTIONS.filter((a) => a.when.includes(vm.powerState) && isUsable(entry.capabilities![a.cap])) : []);
  const canEdit = (entry: Entry) => (entry.capabilities ? isUsable(entry.capabilities.editVm) : false);
  const readOnly = (entry: Entry) => entry.capabilities?.powerOn.status === 'permission_required';

  const canRemove=(entry:Entry)=>entry.connection.platform==='esxi'&&!entry.simulated&&canEdit(entry)&&!!window.ivm.removeVm;
  const canConsole=(entry:Entry,vm:VmDTO)=>vm.powerState==='on'&&entry.capabilities?.console.status==='supported'&&!!window.ivm.openConsoleWindow;
  const openConsoleWindow=async(entry:Entry,vm:VmDTO)=>{
    try{if(window.ivm.openConsoleWindow)await unwrap(window.ivm.openConsoleWindow({connectionId:entry.connection.id,vmId:vm.id}));}
    catch(e){onError(errorMessage(e));}
  };
  const offersVmrc=(entry:Entry)=>!!window.ivm.openVmrc&&entry.connection.platform==='esxi'&&!entry.simulated&&!entry.connection.readOnly&&entry.connection.enabled&&entry.connection.tlsStatus==='trusted';
  const openVmrc=async(entry:Entry,vm:VmDTO)=>{
    if(!offersVmrc(entry)||vm.powerState!=='on'||!window.ivm.openVmrc)return;
    try{await unwrap(window.ivm.openVmrc({connectionId:entry.connection.id,vmId:vm.id}));}
    catch(e){onError(errorMessage(e));}
  };
  const remove=async(entry:Entry,vm:VmDTO,mode:RemoveMode)=>{
    if(!window.ivm.removeVm)return;
    setBusy(true);onError(null);
    try{
      const r=await unwrap(window.ivm.removeVm({connectionId:entry.connection.id,vmId:vm.id,mode,confirmed:true,...(mode==='destroy'?{acknowledgeDiskDeletion:true}:{})}));
      onNotice(vm.name+': '+r.message);await onChanged();
    }catch(e){onError(errorMessage(e));}finally{setBusy(false);}
  };

  const rowButtons = (entry: Entry, vm: VmDTO): ReactNode => (
    <>
      {available(entry, vm).map((a) => (
        <VmIconButton key={a.action} icon={powerIcons[a.action]} label={a.label} danger={a.danger??false} disabled={busy} onClick={()=>trigger(entry,vm,a)}/>
      ))}
      {entry.capabilities && isUsable(entry.capabilities.snapshotList) && <VmIconButton icon="snapshot" label="Snapshots" disabled={busy} onClick={()=>setSnap({entry,vm})}/>}
      {window.ivm.openConsoleWindow&&entry.capabilities?.console.status==='supported'&&<VmIconButton icon="console" label="Abrir console em janela separada" disabled={!canConsole(entry,vm)} onClick={()=>void openConsoleWindow(entry,vm)}/>}
      {canRemove(entry)&&<>
        <VmIconButton icon="unregister" label="Remover do inventário" disabled={busy||vm.powerState!=='off'} onClick={()=>setRemoval({entry,vm,mode:'unregister'})}/>
        <VmIconButton icon="trash" label="Excluir definitivamente do disco" danger disabled={busy||vm.powerState!=='off'} onClick={()=>setRemoval({entry,vm,mode:'destroy'})}/>
      </>}
      {readOnly(entry) && <small className="muted">Somente leitura</small>}
    </>
  );

  const vmMenu = (entry: Entry, vm: VmDTO, onOpen?: (tab?: 'console' | 'ssh') => void): MenuItem[] => {
    const ok = new Set(available(entry, vm).map((a) => a.action));
    const items: MenuItem[] = [];
    if (onOpen) items.push({ label: 'Abrir detalhes', onClick: () => onOpen() }, { label: 'Abrir console', disabled: vm.powerState !== 'on' || entry.capabilities?.console.status !== 'supported', onClick: () => onOpen('console') }, { label: 'Abrir SSH…', disabled: !vm.ipAddress, onClick: () => onOpen('ssh') }, { separator: true, label: '' });
    if(window.ivm.openConsoleWindow&&entry.capabilities?.console.status==='supported')items.push({label:'Abrir console em janela separada',disabled:!canConsole(entry,vm),onClick:()=>void openConsoleWindow(entry,vm)});
    if(offersVmrc(entry))items.push({label:'Abrir no VMware Remote Console (VMRC)',disabled:vm.powerState!=='on',onClick:()=>void openVmrc(entry,vm)});
    for (const a of ACTIONS) items.push({ label: a.label, danger: a.danger, disabled: busy || !ok.has(a.action), onClick: () => trigger(entry, vm, a) });
    items.push({ separator: true, label: '' },
      { label: 'Renomear…', disabled: busy || !canEdit(entry), onClick: () => setRename({entry,vm}) },
      { label: 'Editar configurações…', disabled: busy || !canEdit(entry), onClick: () => setEdit({ entry, vm }) },
      { label: 'Snapshots…', disabled: busy || !(entry.capabilities && isUsable(entry.capabilities.snapshotList)), onClick: () => setSnap({ entry, vm }) },
      { separator: true, label: '' },
      { label: 'Copiar nome', onClick: () => void copy(vm.name, onNotice, onError) },
      { label: 'Copiar endereço IP', disabled: !vm.ipAddress, onClick: () => void copy(vm.ipAddress ?? '', onNotice, onError) });
    if(canRemove(entry))items.push({separator:true,label:''},
      {label:'Remover do inventário',disabled:busy||vm.powerState!=='off',onClick:()=>setRemoval({entry,vm,mode:'unregister'})},
      {label:'Excluir definitivamente do disco',danger:true,disabled:busy||vm.powerState!=='off',onClick:()=>setRemoval({entry,vm,mode:'destroy'})});
    return items;
  };

  const dialogs: ReactNode = (
    <>
      {confirm && (
        <ConfirmDialog
          title={`${confirm.a.verb}?`}
          summary={[['Máquina virtual', confirm.vm.name], ['Conexão', `${confirm.entry.connection.name} (${confirm.entry.connection.host})`],
            ['Estado atual', POWER_LABELS[confirm.vm.powerState]], ['Impacto', confirm.a.impact]]}
          confirmLabel={confirm.a.verb}
          {...(confirm.a.danger ? { requireAck: 'Entendo o risco de perda de dados' } : {})}
          onCancel={() => setConfirm(null)}
          onConfirm={() => { const x = confirm; setConfirm(null); void power(x.entry, x.vm, x.a); }}
        />
      )}
      {removal&&<ConfirmDialog
        title={removal.mode==='destroy'?'Excluir VM definitivamente do disco?':'Remover VM do inventário?'}
        summary={[['Máquina virtual',removal.vm.name],['Servidor',removal.entry.connection.name+' ('+removal.entry.connection.host+')'],
          ['Impacto',removal.mode==='destroy'?'O ESXi excluirá a VM e os arquivos que pertencem a ela, incluindo discos e snapshots. Esta ação é irreversível.':'A VM sairá do inventário. Os arquivos permanecerão no datastore; será possível registrá-la novamente pelo VMX.']]}
        confirmLabel={removal.mode==='destroy'?'Excluir do disco':'Remover do inventário'}
        {...(removal.mode==='destroy'?{requireAck:'Confirmo a exclusão permanente dos arquivos desta VM'}:{})}
        onCancel={()=>setRemoval(null)} onConfirm={()=>{const r=removal;setRemoval(null);void remove(r.entry,r.vm,r.mode);}}/>}
      {snap && (
        <SnapshotsDialog connectionId={snap.entry.connection.id} vm={snap.vm}
          canWrite={snap.entry.capabilities ? isUsable(snap.entry.capabilities.snapshotCreate) : false}
          onClose={() => setSnap(null)} onNotice={onNotice} onError={onError} />
      )}
      {rename&&<RenameVmDialog entry={rename.entry} vm={rename.vm} onClose={()=>setRename(null)} onSaved={m=>{setRename(null);onNotice(m);void onChanged();}}/>}
      {edit && (
        <EditVmDialog connectionId={edit.entry.connection.id} vmId={edit.vm.id} onClose={() => setEdit(null)} onError={onError}
          onSaved={(m) => { setEdit(null); onNotice(m); void onChanged(); }} />
      )}
    </>
  );

  return { busy, rowButtons, vmMenu, dialogs, canEdit, readOnly, openRename:(entry:Entry,vm:VmDTO)=>setRename({entry,vm}), openEdit: (entry: Entry, vm: VmDTO) => setEdit({ entry, vm }) };
}
export type VmActions = ReturnType<typeof useVmActions>;
