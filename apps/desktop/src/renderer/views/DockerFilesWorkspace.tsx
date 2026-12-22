import { useEffect, useRef, useState } from 'react';
import type { DockerStorageTarget, SftpEntryDTO, SftpOpenDTO, SftpOpenRequest, SshProfileDTO } from '@ivm/shared';
import { unwrap, errorMessage } from '../api';
import { SftpFileManager } from './SftpFileManager';

export interface DockerFilesTarget {id:string;name:string;kind:'container'|'image'|'service'|'volume';running?:boolean}
type Choice={key:string;label:string;storage?:DockerStorageTarget;live?:boolean;canWrite?:boolean};
interface Mount { Type?:string; Name?:string; Source?:string; Destination?:string; Target?:string; RW?:boolean; ReadOnly?:boolean; VolumeOptions?:{Subpath?:string} }

function baseChoices(target:DockerFilesTarget):Choice[]{
  if(target.kind==='volume')return [{key:'volume',label:'Volume · '+target.name,storage:{kind:'volume',id:target.id},canWrite:true}];
  if(target.kind==='image')return [{key:'root',label:'Conteúdo da imagem · somente leitura',storage:{kind:'image',id:target.id}}];
  if(target.kind==='service')return [];
  return [...(target.running?[{key:'live',label:'Sistema de arquivos em execução',live:true}]:[]),
    {key:'root',label:'Sistema de arquivos · somente leitura',storage:{kind:'container',id:target.id}}];
}
function mountChoices(target:DockerFilesTarget, value:unknown):Choice[]{
  if(!Array.isArray(value)||!value[0]||typeof value[0]!=='object')return [];
  const item=value[0] as {Id?:string;ID?:string;Mounts?:Mount[];Spec?:{TaskTemplate?:{ContainerSpec?:{Mounts?:Mount[]}}}};
  const service=target.kind==='service';
  const mounts=service?item.Spec?.TaskTemplate?.ContainerSpec?.Mounts:item.Mounts;
  const id=service?item.ID:target.id;
  if(!id||!Array.isArray(mounts))return [];
  return mounts.flatMap(m=>{
    const destination=service?m.Target:m.Destination;
    if(!destination||!['volume','bind'].includes(m.Type??'')||m.VolumeOptions?.Subpath)return [];
    const name=m.Type==='volume'?(m.Name||m.Source||'Volume'):'Pasta do host';
    return [{key:'mount:'+destination,label:destination+' · '+name,storage:{kind:service?'serviceMount':'containerMount',id,destination},
      canWrite:service?!m.ReadOnly:m.RW===true} satisfies Choice];
  });
}

export function DockerFilesWorkspace({ server, target, close, onNotice }: {
  server:SshProfileDTO; target:DockerFilesTarget; close:()=>void; onNotice:(message:string)=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [choices,setChoices]=useState(()=>baseChoices(target));
  const [selected,setSelected]=useState(()=>baseChoices(target)[0]?.key??'');
  const [writable,setWritable]=useState(false);
  const [session,setSession]=useState<SftpOpenDTO>();
  const [openedLabel,setOpenedLabel]=useState('');
  const [error,fail]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [loadingMounts,setLoadingMounts]=useState(target.kind==='container'||target.kind==='service');
  const [mountError,setMountError]=useState('');
  const active=useRef(true),sessionRef=useRef<SftpOpenDTO|undefined>(undefined);
  const choice=choices.find(c=>c.key===selected);

  async function connect(req:SftpOpenRequest,label:string){
    setBusy(true);fail(null);
    try{
      if(sessionRef.current){
        await unwrap(window.ivm.closeSftp(sessionRef.current.id));
        sessionRef.current=undefined;setSession(undefined);
      }
      const next=await unwrap(window.ivm.openSftp(req));
      if(!active.current){void unwrap(window.ivm.closeSftp(next.id)).catch(()=>undefined);return;}
      sessionRef.current=next;setSession(next);setOpenedLabel(label);
    }catch(e){if(active.current)fail(errorMessage(e));}
    finally{if(active.current)setBusy(false);}
  }

  useEffect(()=>{
    const el=dialog.current!;el.showModal();active.current=true;
    return()=>{active.current=false;el.close();if(sessionRef.current)void unwrap(window.ivm.closeSftp(sessionRef.current.id)).catch(()=>undefined);};
  },[]);
  useEffect(()=>{
    if(target.kind!=='container'&&target.kind!=='service')return;
    let valid=true;
    if(!window.ivm.docker){setMountError('Atualize o aplicativo para consultar as montagens.');setLoadingMounts(false);return;}
    void unwrap(window.ivm.docker({profileId:server.id,id:target.id,action:target.kind==='service'?'inspectService':'inspectContainer'}))
      .then(r=>{
        if(!valid)return;
        const next=[...baseChoices(target),...mountChoices(target,JSON.parse(r.logs))];
        setChoices(next);setSelected(current=>current||next[0]?.key||'');
      }).catch(e=>{if(valid)setMountError(errorMessage(e));}).finally(()=>{if(valid)setLoadingMounts(false);});
    return()=>{valid=false;};
  },[server.id,target]);

  useEffect(()=>{
    if(target.kind!=='container'||!target.running)return;
    let valid=true;
    setBusy(true);
    void unwrap(window.ivm.openSftp({profileId:server.id,containerId:target.id})).then(next=>{
      if(valid&&active.current){sessionRef.current=next;setSession(next);setOpenedLabel('Sistema de arquivos em execução');}
      else void unwrap(window.ivm.closeSftp(next.id)).catch(()=>undefined);
    }).catch(e=>{if(valid&&active.current)fail(errorMessage(e));}).finally(()=>{if(valid&&active.current)setBusy(false);});
    return()=>{valid=false;};
  },[server.id,target.id,target.kind,target.running]);

  function access(){
    if(!choice||busy)return;
    if(choice.live){void connect({profileId:server.id,containerId:target.id},choice.label);return;}
    if(!choice.storage)return;
    const storage=choice.storage;
    if(storage.kind==='volume'||storage.kind==='containerMount'||storage.kind==='serviceMount'){
      const write=writable&&choice.canWrite===true;
      if(!window.confirm('Acessar '+choice.label+' com a imagem auxiliar oficial Alpine (baixada se necessário)?\n'+
        (write?'ATENÇÃO: alterações afetam diretamente os dados persistentes. Se estiverem em uso, pare os aplicativos antes de editar.':'O acesso será somente leitura. Nenhuma máquina original será iniciada.')))return;
      void connect({profileId:server.id,dockerStorage:{...storage,writable:write,allowPull:true}},choice.label);
    }else void connect({profileId:server.id,dockerStorage:storage},choice.label);
  }
  async function dismiss(){
    try{if(sessionRef.current)await unwrap(window.ivm.closeSftp(sessionRef.current.id));sessionRef.current=undefined;close();}
    catch(e){fail(errorMessage(e));}
  }
  async function open(entry:SftpEntryDTO){
    if(!session)return;
    try {
      const result=await unwrap(window.ivm.openSftpFile({sessionId:session.id,path:entry.path}));
      if(result.opened&&!result.editor)onNotice('Arquivo aberto em uma cópia local.');
    } catch(e){fail(errorMessage(e));}
  }
  return <dialog ref={dialog} className="docker-form docker-files-dialog" aria-label={'Arquivos de '+target.name}
    onCancel={e=>{e.preventDefault();void dismiss();}}>
    <header><h2>{target.name} · Arquivos</h2><small>{server.name}</small><button onClick={()=>void dismiss()}>Fechar janela</button></header>
    <div className="docker-storage-selector">
      <label>Origem dos arquivos<select aria-label="Origem dos arquivos" value={selected} disabled={busy||!choices.length}
        onChange={e=>{setSelected(e.target.value);setWritable(false);}}>
        {!choices.length&&<option value="">Nenhuma montagem disponível</option>}
        {choices.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
      {choice?.canWrite&&<label className="docker-storage-write"><input type="checkbox" checked={writable} disabled={busy}
        onChange={e=>setWritable(e.target.checked)}/> Permitir alterações no volume/pasta</label>}
      <button type="button" disabled={busy||!choice} onClick={access}>Abrir arquivos</button>
      {session&&<span className="docker-storage-mode">Aberto: {openedLabel} · {session.readOnly?'Somente leitura':'Leitura e gravação'}</span>}
    </div>
    {loadingMounts&&<p role="status">Consultando montagens…</p>}
    {mountError&&<p role="alert">Não foi possível consultar as montagens: {mountError}</p>}
    {!choices.length&&!loadingMounts&&!mountError&&<p>Não há volumes ou pastas persistentes configurados neste serviço. Em Swarm, use o nó que contém os dados.</p>}
    {busy&&<p role="status">Abrindo arquivos no Docker… A primeira leitura ou download da imagem auxiliar pode demorar.</p>}
    {error&&<p role="alert">{error}<button onClick={()=>fail(null)}>Fechar aviso</button></p>}
    {session&&<SftpFileManager key={session.id} profile={{...server,name:target.name}} sessionId={session.id} initialPath={session.currentPath}
      readOnly={session.readOnly} onClose={()=>void dismiss()} onError={fail} onNotice={onNotice}
      onOpenFile={entry=>void open(entry)} onChanged={()=>undefined} onPathChange={()=>undefined}/>}
  </dialog>;
}
