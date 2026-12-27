import { useEffect, useRef, useState } from 'react';
import type { DatastoreEntry, EsxiDatastore, EsxiDeploymentOptions, EsxiDeploymentResult, Network } from '@ivm/core';
import type { EsxiDatastoreWindowContext, EsxiDatastoreProgress, EsxiDatastoreRequest, EsxiPackageSelection } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { focusItem, listIndex } from '../keyboard-navigation';
import { SftpFileIcon } from './SftpFileIcon';
import './datastore.css';
import { EsxiDeploymentDialog } from './EsxiDeploymentDialog';
import { EsxiTransferProgress } from './EsxiTransferProgress';

const bytes=(n:number|null)=>n===null?'—':n<1024?n+' B':n<1024**2?(n/1024).toFixed(1)+' KB':n<1024**3?(n/1024**2).toFixed(1)+' MB':(n/1024**3).toFixed(2)+' GB';
const parent=(p:string)=>p.includes('/')?p.slice(0,p.lastIndexOf('/')):'';
const isPackage=(f:DatastoreEntry|undefined)=>f?.kind==='file'&&/\.(vmx|ovf|ova)$/i.test(f.name);
const type=(f:DatastoreEntry)=>f.kind==='directory'?'Pasta':/\.vmx$/i.test(f.name)?'Configuração VMX':/\.vmdk$/i.test(f.name)?'Disco virtual':/\.ova$/i.test(f.name)?'Appliance OVA':/\.ovf$/i.test(f.name)?'Descritor OVF':/\.iso$/i.test(f.name)?'Imagem ISO':'Arquivo';

async function request<T>(req:EsxiDatastoreRequest):Promise<T>{
  if(!window.ivm.esxiDatastore)throw new Error('Atualize o aplicativo para acessar datastores.');
  return await unwrap(window.ivm.esxiDatastore(req)) as T;
}
export function DatastoreView({context}:{context:EsxiDatastoreWindowContext}) {
  const server=context.connection, serverId=server.id, storeId=context.datastore.id;
  const [stores,setStores]=useState<EsxiDatastore[]>(context.stores);
  const [path,setPath]=useState('');
  const [files,setFiles]=useState<DatastoreEntry[]>([]);
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('');
  const [loadingFiles,setLoadingFiles]=useState(false);
  const [busy,setBusy]=useState(false);
  const operation=useRef(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<EsxiDeploymentResult>();
  const [deployToken,setDeployToken]=useState<string>();
  const [cancelling,setCancelling]=useState(false);
  const [cancelError,setCancelError]=useState('');
  const [progress,setProgress]=useState<EsxiDatastoreProgress>();
  const [revision,reload]=useState(0);
  const [newFolder,setNewFolder]=useState<string|null>(null);
  const [source,setSource]=useState<EsxiPackageSelection>();
  const [networks,setNetworks]=useState<Network[]>([]);
  const [menu,setMenu]=useState<{file:DatastoreEntry;x:number;y:number}>();
  const store=stores.find(s=>s.id===storeId&&s.accessible);
  const writable=!!store&&!server.readOnly&&server.tlsStatus==='trusted';
  const locked=busy||loadingFiles;
  const current=files.find(f=>f.path===selected);
  const visible=files.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));
  useEffect(()=>window.ivm.onEsxiDatastoreProgress?.(p=>{if(p.connectionId===serverId)setProgress(p);}),[serverId]);
  useEffect(()=>{
    let active=true;setFiles([]);setSelected('');setMenu(undefined);
    if(!store?.accessible){setLoadingFiles(false);return;}
    setLoadingFiles(true);setError('');
    void request<DatastoreEntry[]>({action:'browse',connectionId:serverId,datastoreId:storeId,path})
      .then(list=>{if(active)setFiles(list);}).catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoadingFiles(false);});
    return()=>{active=false;};
  },[serverId,storeId,store?.accessible,path,revision]);
  function jump(next:string){if(!locked){setPath(next);setQuery('');setSelected('');setMenu(undefined);}}
  async function run(task:()=>Promise<void>){
    if(operation.current)return;operation.current=true;setBusy(true);setError('');setProgress(undefined);setResult(undefined);setMenu(undefined);
    try{await task();}catch(e){setError(errorMessage(e));}finally{operation.current=false;setBusy(false);setProgress(undefined);}
  }
  async function prepare(file:DatastoreEntry){
    if(!writable||locked)return;
    void run(async()=>{
      const info=await request<EsxiPackageSelection|null>({action:'inspectRemote',connectionId:serverId,datastoreId:storeId,path:file.path});
      if(!info)return;
      const list=info.networks.length?await request<Network[]>({action:'networks',connectionId:serverId}):[];
      setNetworks(list);setSource(info);
    });
  }
  function download(file:DatastoreEntry){
    if(locked||file.kind!=='file')return;
    void run(async()=>{await request<null>({action:'download',connectionId:serverId,datastoreId:storeId,path:file.path});});
  }
  function upload(){
    if(!writable||locked||!store)return;
    void run(async()=>{await request<null>({action:'upload',connectionId:serverId,datastoreId:storeId,path,confirmed:true});reload(n=>n+1);});
  }
  function open(file:DatastoreEntry){
    if(!store||locked)return;
    if(file.kind==='directory')jump(file.path);
    else if(isPackage(file)&&writable)void prepare(file);
  }
  function deploy(options:EsxiDeploymentOptions){
    if(!source||!writable||locked)return;
    const info=source;setDeployToken(info.token);setCancelling(false);setCancelError('');
    void run(async()=>{
      setSource(undefined);
      try{const response=await request<EsxiDeploymentResult>({action:'deploy',connectionId:serverId,token:info.token,confirmed:true,options});
      setResult(response);reload(n=>n+1);}finally{setDeployToken(undefined);setCancelling(false);}
    });
  }
  async function cancelDeploy(){
    if(!deployToken||cancelling||progress?.finalizing)return;
    setCancelling(true);setCancelError('');
    try{await request<null>({action:'cancelDeploy',connectionId:serverId,token:deployToken});}
    catch(e){setCancelError(errorMessage(e));setCancelling(false);}
  }
  function createFolder(){
    if(newFolder===null||!newFolder.trim()||!writable||locked)return;
    const folder=newFolder.trim();setNewFolder(null);
    void run(async()=>{await request<null>({action:'mkdir',connectionId:serverId,datastoreId:storeId,path,name:folder,confirmed:true});reload(n=>n+1);});
  }
  function refreshStores(){
    void run(async()=>{const list=await request<EsxiDatastore[]>({action:'stores',connectionId:serverId});setStores(list);
      if(!list.some(s=>s.id===storeId&&s.accessible))setError('Este datastore está inacessível.');reload(n=>n+1);});
  }
  return <section className="esxi-datastore" aria-label="Explorador de datastores ESXi">
    <header className="ds-header">
      <div className="ds-title"><h2>{context.datastore.name}</h2><small>{server.name} · {server.host}</small></div>
      <div className="ds-capacity"><small>{bytes(store?.freeSpace??null)} livres / {bytes(store?.capacity??null)}</small>
        {store&&store.capacity!==null&&store.capacity>0&&store.freeSpace!==null&&<progress max={store.capacity} value={Math.max(0,store.capacity-store.freeSpace)}/>}</div>
      <button disabled={locked||server.tlsStatus!=='trusted'} onClick={refreshStores} title="Atualizar datastore">↻ Atualizar</button>
    </header>
    {!store&&<p role="alert">Armazenamento inacessível. Atualize para verificar a disponibilidade.</p>}
    {server?.readOnly&&<p className="warn">Somente leitura: navegação e download disponíveis.</p>}
    {error&&<div className="ds-error" role="alert">{error}<button aria-label="Fechar erro" onClick={()=>setError('')}>×</button></div>}
    {result&&<div className="ds-result" role="status"><strong>{result.message}</strong>{result.warnings.map((w,i)=><p key={i}>{w}</p>)}<button onClick={()=>setResult(undefined)}>Fechar</button></div>}
    {busy&&<EsxiTransferProgress progress={progress} fallback="Processando…" cancel={cancelling} cancelError={cancelError} onCancel={deployToken?()=>void cancelDeploy():undefined}/>}
    <div className="ds-workspace ds-workspace-single">
      <section className="ds-files" aria-label="Arquivos do datastore">
        <div className="ds-toolbar">
          <button title="Pasta anterior" aria-label="Pasta anterior" disabled={locked||!path} onClick={()=>jump(parent(path))}>↑</button>
          <button disabled={locked||!store||!writable} onClick={()=>setNewFolder('')}>＋ Pasta</button>
          <button disabled={locked||!store||!writable} onClick={upload}>↑ Enviar arquivos</button>
          <button disabled={locked||current?.kind!=='file'} onClick={()=>current&&download(current)}>↓ Baixar</button>
          <button disabled={locked||!writable||!isPackage(current)} onClick={()=>current&&void prepare(current)}>Implantar selecionado</button>
          <input type="search" aria-label="Buscar arquivos no datastore" placeholder="Buscar arquivo…" value={query} onChange={e=>setQuery(e.target.value)} />
        </div>
        <nav className="ds-breadcrumb" aria-label="Caminho do datastore">
          <button disabled={locked||!store} onClick={()=>jump('')}>{context.datastore.name}</button>
          {path.split('/').filter(Boolean).map((part,i,a)=><span key={i}> / <button disabled={locked} onClick={()=>jump(a.slice(0,i+1).join('/'))}>{part}</button></span>)}
        </nav>
        {newFolder!==null&&<form className="ds-newfolder" onSubmit={e=>{e.preventDefault();createFolder();}}><label>Nome da pasta<input autoFocus value={newFolder} onChange={e=>setNewFolder(e.target.value)} required/></label><button type="submit" disabled={!newFolder.trim()||locked}>Criar</button><button type="button" onClick={()=>setNewFolder(null)}>Cancelar</button></form>}
        <div className="ds-table-wrap" tabIndex={0} onKeyDown={e=>{
          if(locked||e.ctrlKey||e.metaKey||e.altKey||e.target instanceof HTMLInputElement||e.target instanceof HTMLButtonElement)return;
          const i=visible.findIndex(f=>f.path===selected),next=listIndex(e.key,i,visible.length);
          if(next!==undefined){e.preventDefault();setSelected(visible[next]!.path);focusItem(e.currentTarget.querySelectorAll<HTMLElement>('tr[data-file-key]')[next]);}
          else if((e.key==='Enter'||(e.key==='ArrowRight'&&current?.kind==='directory'))&&current){e.preventDefault();open(current);}
          else if(e.key==='ArrowLeft'||e.key==='Backspace'){e.preventDefault();jump(parent(path));}
        }}>
          <table><thead><tr><th>Nome</th><th>Tipo</th><th>Tamanho</th><th>Modificado</th></tr></thead>
            <tbody>{visible.map(f=><tr key={f.path} data-file-key={f.path} tabIndex={-1} aria-selected={selected===f.path} className={selected===f.path?'ds-selected':''}
              onClick={e=>{setSelected(f.path);e.currentTarget.focus({preventScroll:true});setMenu(undefined);}} onDoubleClick={()=>open(f)}
              onContextMenu={e=>{e.preventDefault();if(!locked){setSelected(f.path);setMenu({file:f,x:e.clientX,y:e.clientY});}}}>
              <td><SftpFileIcon kind={f.kind==='directory'?'folder':/\.(ova|ovf)$/i.test(f.name)?'archive':'file'} name={f.name} size={20}/>{f.name}</td>
              <td>{type(f)}</td><td>{bytes(f.size)}</td><td>{f.modifiedAt?new Date(f.modifiedAt).toLocaleString('pt-BR'):'—'}</td>
            </tr>)}</tbody></table>
          {loadingFiles?<p role="status">Carregando pasta…</p>:store&&!visible.length?<p>{files.length?'Nenhum resultado.':'Pasta vazia.'}</p>:null}
        </div>
        <footer>{visible.length} item(ns){current?' · '+current.name:''}</footer>
      </section>
    </div>
    {menu&&<div className="ds-menu-backdrop" onClick={()=>setMenu(undefined)}><div className="ctx" role="menu" style={{left:Math.min(menu.x,window.innerWidth-230),top:Math.min(menu.y,window.innerHeight-135)}} onClick={e=>e.stopPropagation()}>
      {menu.file.kind==='directory'?<button role="menuitem" onClick={()=>open(menu.file)}>Abrir pasta</button>:<button role="menuitem" onClick={()=>download(menu.file)}>Baixar arquivo</button>}
      {isPackage(menu.file)&&writable&&<button role="menuitem" onClick={()=>void prepare(menu.file)}>Implantar máquina</button>}
      <button role="menuitem" onClick={()=>setMenu(undefined)}>Fechar</button></div></div>}
    {source&&<EsxiDeploymentDialog key={source.token} source={source} serverName={server.name} stores={stores} networks={networks}
      preferredDestination={storeId} locked={locked||!writable} onCancel={()=>setSource(undefined)} onDeploy={deploy}/>}
  </section>;
}
