import { useEffect, useRef, useState } from 'react';
import type { DockerRequest, DockerResult } from '@ivm/shared';
import { errorMessage } from '../api';

interface Member { id:string; name:string; kind:'container'|'service'; attached:boolean; allowed:boolean; revision:string }
interface NetworkInfo { name:string; driver:string; scope:string; attachable:boolean; subnets:{Subnet?:string;Gateway?:string}[]; members:Member[] }

export function DockerNetworkMembers({network,profileId,server,send,close,onChanged}:{
  network:{id:string;name:string};profileId:string;server:string;
  send:(request:DockerRequest)=>Promise<DockerResult>;close:()=>void;onChanged:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [data,setData]=useState<NetworkInfo>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [filter,setFilter]=useState('');
  const [revision,reload]=useState(0);
  const changed=useRef(false);
  useEffect(()=>{const el=dialog.current!;el.showModal();return()=>el.close();},[]);
  useEffect(()=>{
    let active=true;
    setBusy(true);
    void send({profileId,id:network.id,action:'readNetworkMembers'}).then(r=>{
      if(active)setData(JSON.parse(r.logs) as NetworkInfo);
    }).catch(e=>{if(active){setData(undefined);setError(errorMessage(e));}}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[profileId,network.id,send,revision]);
  async function alter(member:Member) {
    if(busy||!data||!member.allowed)return;
    const action=member.attached?'Desconectar':'Conectar';
    if(!window.confirm(action+' '+member.name+' da rede '+data.name+' em '+server+'?\n'+
      (member.kind==='service'?'O Swarm pode recriar as tarefas do serviço. ':'A conectividade do container pode ser alterada. ')+
      'Se for gerenciado por Compose/Stack, atualize também o YAML.'))return;
    setBusy(true);setError('');
    try {
      await send({profileId,id:member.id,action:member.attached?'disconnectNetwork':'connectNetwork',
        spec:{name:member.name,networkTarget:member.kind,networkId:network.id,revision:member.revision}});
      changed.current=true;
    } catch(e){setError(errorMessage(e));}
    finally{reload(n=>n+1);}
  }
  function dismiss(){if(!busy){close();if(changed.current)onChanged();}}
  const members=data?.members.filter(m=>m.name.toLowerCase().includes(filter.toLowerCase()))??[];
  return <dialog className="docker-form docker-resource-dialog" ref={dialog} aria-label={'Editar rede '+network.name}
    onCancel={e=>{e.preventDefault();dismiss();}}>
    <section><header><h2>Rede · {network.name}</h2><small>{server}</small></header>
      {data&&<><div className="docker-network-properties">
        <span>Driver: <b>{data.driver}</b></span><span>Escopo: <b>{data.scope}</b></span>
        <span>Anexável: {data.attachable?'Sim':'Não'}</span>
        {data.subnets.map((n,i)=><span key={i}>{n.Subnet??'—'}{n.Gateway?' · Gateway '+n.Gateway:''}</span>)}
      </div><small>Driver, sub-rede e gateway são fixados na criação da rede. Gerencie os membros sem recriar a rede.</small></>}
      {error&&<p role="alert">{error}</p>}
      {busy&&<p role="status">Consultando rede…</p>}
      <input type="search" aria-label="Filtrar membros da rede" placeholder="Buscar container ou serviço" value={filter} onChange={e=>setFilter(e.target.value)}/>
      <div className="docker-network-list">
        {members.map(m=><div className="docker-network-row" key={m.kind+':'+m.id}>
          <span><strong>{m.name}</strong><small>{m.kind==='service'?'Serviço Swarm':'Container'}</small></span>
          <span className={m.attached?'docker-network-connected':''}>{m.attached?'Conectado':'Desconectado'}</span>
          <button disabled={busy||!m.allowed} onClick={()=>void alter(m)}>{m.attached?'Desconectar':'Conectar'}</button>
        </div>)}
        {!busy&&data&&!members.length&&<p>Nenhum membro compatível encontrado neste servidor.</p>}
      </div>
      <footer><button disabled={busy} onClick={()=>{setError('');reload(n=>n+1);}}>Atualizar</button><button disabled={busy} onClick={dismiss}>Fechar</button></footer>
    </section>
  </dialog>;
}
