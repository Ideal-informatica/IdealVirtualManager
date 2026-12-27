import { useEffect, useState } from 'react';
import type { EsxiHostInfo } from '@ivm/core';
import type { ConnectionInventoryDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { StatusBadge } from '../components';
import { formatDatastoreBytes } from './DatastoreCatalog';
import './datastore.css';

const integer=(n:number|null|undefined,unit='')=>n==null?'—':n.toLocaleString('pt-BR')+unit;
function uptime(boot:string|null,observed:string){
  if(!boot)return '—';
  const seconds=Math.floor((Date.parse(observed)-Date.parse(boot))/1000);
  if(!Number.isFinite(seconds)||seconds<0)return '—';
  return Math.floor(seconds/86400)+' d '+Math.floor(seconds%86400/3600)+' h '+Math.floor(seconds%3600/60)+' min';
}
function Usage({name,used,total,format}:{name:string;used:number|null;total:number|null;format:(n:number|null)=>string}){
  const valid=used!==null&&total!==null&&total>0&&used>=0;
  return <div className="esxi-info-usage"><span>{name}</span><strong>{format(used)} / {format(total)}</strong>
    {valid&&<><progress aria-label={name} value={Math.min(used!,total!)} max={total!}/><small>{Math.round(used!/total!*100)}%</small></>}</div>;
}
export function EsxiServerInfo({entry}:{entry:ConnectionInventoryDTO}){
  const c=entry.connection;
  const [data,setData]=useState<EsxiHostInfo>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    let alive=true;
    setData(undefined);setError('');setLoading(false);
    if(!c.enabled||c.tlsStatus!=='trusted'||entry.simulated||!window.ivm.esxiDatastore)return;
    setLoading(true);
    void unwrap(window.ivm.esxiDatastore({action:'hostInfo',connectionId:c.id})).then(value=>{
      if(alive){if(value&&typeof value==='object'&&'hosts' in value&&Array.isArray(value.hosts))setData(value);
        else setError('O host não informou os detalhes do servidor.');}
    }).catch(e=>{if(alive)setError(errorMessage(e));}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[c.id,c.enabled,c.tlsStatus,entry.simulated,revision]);
  const vms=entry.hosts.flatMap(h=>h.vms);
  return <section className="esxi-info" aria-label="Informações do servidor">
    <div className="esxi-info-toolbar"><h3>Informações do servidor</h3><button disabled={loading||!c.enabled||c.tlsStatus!=='trusted'||entry.simulated} onClick={()=>refresh(n=>n+1)}>↻ Atualizar informações</button></div>
    <dl className="kv esxi-info-identity">
      <div><dt>Conexão</dt><dd>{c.name}</dd></div><div><dt>Endereço</dt><dd>{c.host}:{c.port}</dd></div>
      <div><dt>Situação</dt><dd><StatusBadge status={c.status}/></dd></div>
      <div><dt>VMs</dt><dd>{vms.length} · {vms.filter(v=>v.powerState==='on').length} ligadas · {vms.filter(v=>v.powerState==='off').length} desligadas</dd></div>
      <div><dt>Produto</dt><dd>{data?.product??'VMware ESXi'}</dd></div><div><dt>Versão / Build</dt><dd>{data?[data.version,data.build].filter(Boolean).join(' / ')||'—':'—'}</dd></div>
      <div><dt>API</dt><dd>{data?.apiVersion||'—'}</dd></div><div><dt>Última consulta</dt><dd>{data?new Date(data.observedAt).toLocaleString('pt-BR'):'—'}</dd></div>
    </dl>
    {loading&&<p role="status">Consultando informações do ESXi…</p>}
    {entry.error&&<p role="alert" className="error-text">{entry.error}</p>}
    {error&&<p role="alert" className="error-text">{error}</p>}
    {!entry.simulated&&c.tlsStatus!=='trusted'&&<p className="muted">Confirme o certificado TLS na aba Conexões para consultar o hardware.</p>}
    {entry.simulated&&<p className="muted">Conexão simulada. Detalhes do hardware físico indisponíveis.</p>}
    {data?.hosts.map(h=><section key={h.id} className="esxi-host-card">
      <h3>{h.name}</h3><div className="esxi-info-grid">
        <dl className="kv">
          <div><dt>Fabricante / Modelo</dt><dd>{[h.vendor,h.model].filter(Boolean).join(' / ')||'—'}</dd></div>
          <div><dt>Processador</dt><dd>{h.cpuModel??'—'}</dd></div>
          <div><dt>Soquetes / Núcleos / Threads</dt><dd>{integer(h.cpuPackages)} / {integer(h.cpuCores)} / {integer(h.cpuThreads)}</dd></div>
          <div><dt>Frequência por núcleo</dt><dd>{integer(h.cpuMhz,' MHz')}</dd></div>
          <div><dt>Tempo ligado</dt><dd>{uptime(h.bootTime,data.observedAt)}</dd></div>
          <div><dt>Modo manutenção</dt><dd>{h.maintenance===null?'—':h.maintenance?'Ativo':'Inativo'}</dd></div>
        </dl>
        <div className="esxi-info-meters">
          <Usage name="CPU" used={h.cpuUsedMhz} total={h.cpuMhz!==null&&h.cpuCores!==null?h.cpuMhz*h.cpuCores:null} format={n=>integer(n,' MHz')}/>
          <Usage name="Memória RAM" used={h.memoryUsedMiB===null?null:h.memoryUsedMiB*1024**2} total={h.memoryBytes} format={formatDatastoreBytes}/>
        </div>
      </div>
    </section>)}
    {data?.storage&&<section className="esxi-host-card"><h3>Armazenamento</h3><Usage name="Datastores" used={data.storage.capacity-data.storage.freeSpace} total={data.storage.capacity} format={formatDatastoreBytes}/><small className="muted">Livre: {formatDatastoreBytes(data.storage.freeSpace)}</small></section>}
  </section>;
}
