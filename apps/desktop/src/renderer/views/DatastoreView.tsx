import { useEffect, useRef, useState } from 'react';
import type { DatastoreEntry, EsxiDatastore, EsxiDeploymentResult, Network } from '@ivm/core';
import type { EsxiDatastoreWindowContext, EsxiDatastoreProgress, EsxiDatastoreRequest, EsxiPackageSelection } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { focusItem, listIndex } from '../keyboard-navigation';
import { SftpFileIcon } from './SftpFileIcon';
import './datastore.css';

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
  const [progress,setProgress]=useState<EsxiDatastoreProgress>();
  const [revision,reload]=useState(0);
  const [newFolder,setNewFolder]=useState<string|null>(null);
  const [source,setSource]=useState<EsxiPackageSelection>();
  const [name,setName]=useState('');
  const [destination,setDestination]=useState('');
  const [provisioning,setProvisioning]=useState<'thin'|'thick'>('thin');
  const [networks,setNetworks]=useState<Network[]>([]);
  const [mapping,setMapping]=useState<Record<string,string>>({});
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
  async function prepare(file?:DatastoreEntry){
    if(!writable||locked)return;
    void run(async()=>{
      const info=await request<EsxiPackageSelection|null>(file?{action:'inspectRemote',connectionId:serverId,datastoreId:storeId,path:file.path}:{action:'selectLocal',connectionId:serverId});
      if(!info)return;
      const list=info.networks.length?await request<Network[]>({action:'networks',connectionId:serverId}):[];
      setNetworks(list);setMapping(Object.fromEntries(info.networks.map(n=>[n,list.find(l=>l.name===n)?.id??(list.length===1?list[0]!.id:'')])));
      setName(info.name.replace(/\.(?:vmx|ovf|ova)$/i,''));setDestination(storeId||stores.find(s=>s.accessible)?.id||'');setProvisioning('thin');setSource(info);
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
  const remoteVmx=source?.origin==='datastore'&&source.format==='vmx';
  const ready=!!source&&!!name.trim()&&(remoteVmx||!!destination)&&source.networks.every(n=>!!mapping[n]);
  function deploy(){
    if(!ready||!source||!writable||locked)return;
    const info=source;
    if(!window.confirm('Implantar '+name+' em '+server?.name+'?\n'+(remoteVmx?'Registrar o VMX na pasta atual, sem copiar os arquivos.':info.format==='vmx'?'Enviar a pasta de backup e registrar a VM.':'Importar o appliance no datastore de destino.')+'\nA máquina permanecerá desligada.'))return;
    void run(async()=>{
      // Selection token is single-use. Do not offer repeat with an old token if a task failed.
      setSource(undefined);
      const response=await request<EsxiDeploymentResult>({action:'deploy',connectionId:serverId,token:info.token,confirmed:true,options:{
        name:name.trim(),datastoreId:remoteVmx?info.datastoreId!:destination,provisioning,networks:info.networks.map(n=>({source:n,networkId:mapping[n]!}))
      }});
      setResult(response);reload(n=>n+1);
    });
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
      <button disabled={locked||!store||!writable} className="primary" onClick={()=>void prepare()}>Implantar do computador</button>
      <button disabled={locked||server.tlsStatus!=='trusted'} onClick={refreshStores} title="Atualizar datastore">↻ Atualizar</button>
    </header>
    {!store&&<p role="alert">Armazenamento inacessível. Atualize para verificar a disponibilidade.</p>}
    {server?.readOnly&&<p className="warn">Somente leitura: navegação e download disponíveis.</p>}
    {error&&<div className="ds-error" role="alert">{error}<button aria-label="Fechar erro" onClick={()=>setError('')}>×</button></div>}
    {result&&<div className="ds-result" role="status"><strong>{result.message}</strong>{result.warnings.map((w,i)=><p key={i}>{w}</p>)}<button onClick={()=>setResult(undefined)}>Fechar</button></div>}
    {busy&&<div className="ds-progress" role="status"><strong>{progress?.phase??'Processando…'}</strong><span>{progress?.item??'Aguarde a resposta do ESXi.'}</span>
      {progress&&<><progress {...(progress.total!==null&&progress.total>0?{max:progress.total,value:progress.transferred}:{})}/><small>{bytes(progress.transferred)}{progress.total!==null?' / '+bytes(progress.total):''}</small></>}</div>}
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
    {source&&<div className="ds-overlay"><section role="dialog" aria-modal="true" aria-label="Implantar máquina virtual" className="ds-deploy">
      <header><h3>Implantar máquina virtual</h3><button aria-label="Fechar implantação" onClick={()=>setSource(undefined)}>×</button></header>
      <div className="ds-source"><strong>{source.name}</strong><small>{source.origin==='local'?'Computador local':source.path} · {source.format.toUpperCase()}</small></div>
      <label>Nome da máquina<input autoFocus value={name} onChange={e=>setName(e.target.value)} maxLength={80}/></label>
      {remoteVmx?<p>Registrar os arquivos onde estão, sem copiar ou substituir o backup.</p>:<label>Datastore de destino<select value={destination} onChange={e=>setDestination(e.target.value)}><option value="">Selecionar</option>{stores.filter(s=>s.accessible).map(s=><option key={s.id} value={s.id}>{s.name} ({bytes(s.freeSpace)} livres)</option>)}</select></label>}
      {source.format==='vmx'&&source.origin==='local'&&<p className="warn">A pasta que contém o VMX e seus discos será copiada para uma nova pasta no datastore. Use um backup completo de uma VM desligada.</p>}
      {source.format!=='vmx'&&<><label>Provisionamento de discos<select value={provisioning} onChange={e=>setProvisioning(e.target.value as 'thin'|'thick')}><option value="thin">Thin (dinâmico)</option><option value="thick">Thick (pré-alocado)</option></select></label>
        {!!source.networks.length&&<fieldset><legend>Mapeamento de redes</legend>{source.networks.map(n=><label key={n}>{n}<select value={mapping[n]??''} onChange={e=>setMapping(m=>({...m,[n]:e.target.value}))}><option value="">Selecionar rede de destino</option>{networks.map(net=><option key={net.id} value={net.id}>{net.name}</option>)}</select></label>)}</fieldset>}
        {source.format==='ova'&&source.origin==='datastore'&&<p className="warn">O OVA remoto será preparado temporariamente no computador. É necessário espaço local para o arquivo completo.</p>}</>}
      <footer><button onClick={()=>setSource(undefined)}>Cancelar</button><button className="primary" disabled={!ready||locked} onClick={deploy}>Implantar</button></footer>
    </section></div>}
  </section>;
}
