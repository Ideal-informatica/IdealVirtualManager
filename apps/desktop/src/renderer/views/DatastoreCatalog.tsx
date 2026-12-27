import { useEffect, useState } from 'react';
import type { EsxiDatastore } from '@ivm/core';
import type { ConnectionDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import './datastore.css';

export function formatDatastoreBytes(n:number|null){
  return n===null?'—':n<1024?n+' B':n<1024**2?(n/1024).toFixed(1)+' KB':n<1024**3?(n/1024**2).toFixed(1)+' MB':(n/1024**3).toFixed(2)+' GB';
}

/** Real occupied bytes plus additional VM growth reported by ESXi. */
export function datastoreForecast(s:EsxiDatastore){
  if(!s.accessible||s.capacity===null||s.freeSpace===null||s.capacity<=0||s.freeSpace<0||s.freeSpace>s.capacity)return null;
  const used=s.capacity-s.freeSpace;
  const n=s.uncommitted;
  const projected=n==null||n<0||!Number.isSafeInteger(used+n)?null:used+n;
  return {used,projected,remaining:projected===null?null:s.capacity-projected};
}
export function DatastoreCatalog({connection}:{connection:ConnectionDTO}){
  const [stores,setStores]=useState<EsxiDatastore[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  const [opening,setOpening]=useState<Set<string>>(new Set());
  useEffect(()=>{
    let active=true;
    setStores([]);setLoading(false);setError('');
    if(!connection.enabled||connection.tlsStatus!=='trusted')return;
    if(!window.ivm.esxiDatastore){setError('Atualize o aplicativo para acessar datastores.');return;}
    setLoading(true);
    void unwrap(window.ivm.esxiDatastore({action:'stores',connectionId:connection.id})).then(data=>{
      if(active)setStores((data as EsxiDatastore[]).slice().sort((a,b)=>a.name.localeCompare(b.name,'pt-BR',{numeric:true,sensitivity:'base'})));
    }).catch(err=>{if(active)setError(errorMessage(err));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[connection.id,connection.enabled,connection.tlsStatus,revision]);
  async function open(store:EsxiDatastore){
    if(!store.accessible||opening.has(store.id)||!window.ivm.openEsxiDatastoreWindow)return;
    setError('');setOpening(old=>new Set(old).add(store.id));
    try{await unwrap(window.ivm.openEsxiDatastoreWindow({connectionId:connection.id,datastoreId:store.id}));}
    catch(err){setError(errorMessage(err));}
    finally{setOpening(old=>{const next=new Set(old);next.delete(store.id);return next;});}
  }
  return <section className="ds-catalog" aria-label="Datastores do servidor">
    <div className="ds-catalog-toolbar"><h3>Armazenamentos</h3><button onClick={()=>reload(n=>n+1)} disabled={loading||!connection.enabled||connection.tlsStatus!=='trusted'}>↻ Atualizar datastores</button></div>
    {!connection.enabled&&<p className="warn">Conexão desabilitada.</p>}
    {connection.tlsStatus!=='trusted'&&<p role="alert">Confirme o certificado TLS em Conexões.</p>}
    {error&&<p role="alert" className="error-text">{error}</p>}
    {stores.length>0&&<p className="muted ds-forecast-note">Previsão: espaço usado atual + crescimento potencial das VMs informado pelo ESXi (incluindo discos thin e swap). Não é uma garantia de consumo futuro.</p>}
    {loading?<p role="status">Consultando datastores…</p>:stores.length?
      <table><thead><tr><th>Nome</th><th>Capacidade</th><th>Espaço livre</th><th>Utilização atual</th><th>Provisionado (previsto)</th><th>Saldo previsto</th><th>Estado</th><th>Ações</th></tr></thead>
        <tbody>{stores.map(s=>{const estimate=datastoreForecast(s);const pct=estimate?.projected!=null&&s.capacity?Math.round(estimate.projected/s.capacity*100):null;return <tr key={s.id} onDoubleClick={()=>void open(s)}>
          <td><button className="vm-link" disabled={!s.accessible||opening.has(s.id)} onClick={()=>void open(s)}>{s.name}</button></td>
          <td>{formatDatastoreBytes(s.capacity)}</td><td>{formatDatastoreBytes(s.freeSpace)}</td>
          <td>{s.capacity!==null&&s.capacity>0&&s.freeSpace!==null?<div className="ds-usage"><progress max={s.capacity} value={Math.max(0,s.capacity-s.freeSpace)}/><small>{Math.round(Math.max(0,1-s.freeSpace/s.capacity)*100)}%</small></div>:'—'}</td>
          <td>{estimate?.projected!=null?<div className="ds-forecast"><strong className={estimate.remaining!<0?'ds-overcommit':''}>{formatDatastoreBytes(estimate.projected)}</strong><small>{pct}%{estimate.remaining!<0?' · Excede a capacidade':''}</small><progress max={s.capacity!} value={Math.min(s.capacity!,estimate.projected)} className={estimate.remaining!<0?'ds-overcommit-bar':''}/></div>:<span className="muted">Não informado</span>}</td>
          <td>{estimate?.remaining!=null?<span className={estimate.remaining<0?'ds-overcommit':''}>{estimate.remaining<0?'Faltariam '+formatDatastoreBytes(-estimate.remaining):formatDatastoreBytes(estimate.remaining)}</span>:'—'}</td>
          <td>{s.accessible?'Disponível':'Inacessível'}</td>
          <td><button disabled={!s.accessible||opening.has(s.id)} onClick={()=>void open(s)} aria-label={'Abrir explorador de '+s.name}>{opening.has(s.id)?'Abrindo…':'Abrir explorador'}</button></td>
        </tr>})}</tbody>
      </table>:connection.enabled&&connection.tlsStatus==='trusted'&&!error?<p className="muted">Nenhum datastore disponível.</p>:null}
  </section>;
}
