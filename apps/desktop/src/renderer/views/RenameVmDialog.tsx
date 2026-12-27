import { useEffect, useState } from 'react';
import type { ConnectionInventoryDTO, VmDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';

export function RenameVmDialog({entry,vm,onClose,onSaved}:{entry:ConnectionInventoryDTO;vm:VmDTO;onClose:()=>void;onSaved:(message:string)=>void}){
  const [name,setName]=useState(vm.name);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [path,setPath]=useState<string|null>();
  useEffect(()=>{
    let alive=true;
    void unwrap(window.ivm.getVmDetails({connectionId:entry.connection.id,vmId:vm.id})).then(d=>{if(alive)setPath(d.vmxPath);}).catch(()=>{if(alive)setPath(null);});
    return()=>{alive=false;};
  },[entry.connection.id,vm.id]);
  const next=name.trim();
  const valid=next.length>0&&next.length<=80&&next!==vm.name&&!/[\\/%]/.test(next);
  async function save(){
    if(!valid||busy)return;
    setBusy(true);setError('');
    try{
      const result=await unwrap(window.ivm.editVm({connectionId:entry.connection.id,vmId:vm.id,name:next,confirmed:true}));
      onSaved(result.state==='succeeded'?'Máquina virtual renomeada: '+next:result.message);
    }catch(e){setError(errorMessage(e));}finally{setBusy(false);}
  }
  return <div className="ds-overlay"><form className="ds-deploy" role="dialog" aria-modal="true" aria-label="Renomear máquina virtual" onSubmit={e=>{e.preventDefault();void save();}} onKeyDown={e=>{if(e.key==='Escape'&&!busy)onClose();}}>
    <header><h3>Renomear máquina virtual</h3><button type="button" aria-label="Fechar" disabled={busy} onClick={onClose}>×</button></header>
    <p>{entry.connection.name} · {vm.name}</p>
    <label>Novo nome<input autoFocus value={name} maxLength={80} disabled={busy} onFocus={e=>e.currentTarget.select()} onChange={e=>setName(e.target.value)}/></label>
    {path&&<p className="muted esxi-vmx-path">VMX atual: {path}</p>}
    <small className="muted">Altera apenas o nome no inventário ESXi; os arquivos e a pasta da VM permanecem intactos. O IVM verifica conflitos de pasta em novas importações.</small>
    {error&&<p role="alert" className="error-text">{error}</p>}
    <footer><button type="button" disabled={busy} onClick={onClose}>Cancelar</button><button className="primary" type="submit" disabled={!valid||busy}>{busy?'Renomeando…':'Renomear'}</button></footer>
  </form></div>;
}
