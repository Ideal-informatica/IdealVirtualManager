import { useEffect, useState } from 'react';
import { PLATFORM_LABELS, type PlatformType } from '@ivm/core';
import type { DashboardDTO, InventoryDTO } from '@ivm/shared';
import { Empty, StatusBadge } from '../components';
import { unwrap } from '../api';
import { readDockerServerCatalog } from './docker-server-catalog';
import type { VmFilter } from './InventoryView';

const fmt = (n: number) => new Intl.NumberFormat('pt-BR').format(n);
const METRIC_LABELS = { cpu: 'CPU', memory: 'Memória', storage: 'Armazenamento' } as const;

interface DockerSummary { configured:number; reachable:number; total:number; running:number; loading:boolean }
function useDockerSummary(refresh:unknown){
  const [summary,setSummary]=useState<DockerSummary>({configured:0,reachable:0,total:0,running:0,loading:false});
  useEffect(()=>{
    let active=true;
    const ids=readDockerServerCatalog()??[];
    const docker=window.ivm.docker;
    if(!ids.length||!docker){setSummary({configured:0,reachable:0,total:0,running:0,loading:false});return;}
    setSummary({configured:ids.length,reachable:0,total:0,running:0,loading:true});
    void (async()=>{
      try{
        const profiles=(await unwrap(window.ivm.listSshProfiles())).filter(p=>ids.includes(p.id));
        // Query only the explicitly configured Docker catalog, never every SSH server.
        const results=await Promise.allSettled(profiles.map(async p=>{
          if(p.hostKeyStatus!=='trusted')throw new Error('SSH não confiável');
          return unwrap(docker({profileId:p.id,action:'containers'}));
        }));
        if(!active)return;
        const successful=results.flatMap(r=>r.status==='fulfilled'?[r.value.rows]:[]);
        const counts=successful.flat();
        setSummary({configured:profiles.length,reachable:successful.length,total:counts.length,running:counts.filter(row=>row[3]==='running').length,loading:false});
      }catch{if(active)setSummary({configured:ids.length,reachable:0,total:0,running:0,loading:false});}
    })();
    return()=>{active=false;};
  },[refresh]);
  return summary;
}
export function DashboardView({ data, inventory, onGoToConnections, onShowVms, onOpenDocker }: {
  data:DashboardDTO|null;inventory:InventoryDTO|null;onGoToConnections:()=>void;
  onShowVms:(filter:VmFilter,platform?:PlatformType)=>void;onOpenDocker:()=>void;
}) {
  const docker=useDockerSummary(data?.generatedAt);
  if ((!data || data.connections.length === 0)&&!docker.configured) {
    return (
      <Empty title="Nenhuma conexão cadastrada">
        <p>Cadastre um servidor para ver o estado das conexões, as máquinas virtuais e as métricas.</p>
        <button className="primary" onClick={onGoToConnections}>Adicionar conexão</button>
      </Empty>
    );
  }
  const c={on:0,off:0,suspended:0,unknown:0,total:0};
  for(const entry of inventory?.connections??[])for(const host of entry.hosts)for(const vm of host.vms){c[vm.powerState]++;c.total++;}
  const configured=[...new Set((data?.connections??[]).map(x=>x.platform))];
  const cards=[['Total de VMs',c.total,'all'],['Ligadas',c.on,'on'],['Desligadas',c.off,'off'],['Suspensas',c.suspended,'suspended'],['Indisponíveis',c.unknown,'unknown']] as const;
  return (
    <section>
      <h2>Painel</h2>
      <div className="cards">
        {cards.map(([label,count,filter])=><button type="button" className="card dashboard-card" key={label} aria-label={label+': '+fmt(count)} onClick={()=>onShowVms(filter)}><span className="card-n">{fmt(count)}</span><span>{label}</span></button>)}
        {docker.configured>0&&<button type="button" className="card dashboard-card" aria-label={'Containers Docker: '+(docker.loading?'consultando':docker.reachable?fmt(docker.total):'indisponível')} onClick={onOpenDocker}><span className="card-n">{docker.loading?'…':docker.reachable?fmt(docker.total):'—'}</span><span>Containers Docker</span><small className="muted">{docker.loading?'Consultando servidores…':docker.reachable?fmt(docker.running)+' em execução'+(docker.reachable<docker.configured?' · parcial':''):'Não foi possível consultar'}</small></button>}
      </div>
      {docker.configured>0&&<p className="muted">Total de VMs e containers: {docker.loading?'…':docker.reachable===docker.configured?fmt(c.total+docker.total):docker.reachable?fmt(c.total+docker.total)+' (parcial)':'indisponível'}</p>}
      {(configured.length>0||docker.configured>0)&&<div className="dashboard-platforms">
        {configured.map(platform=>{
          const entries=(inventory?.connections??[]).filter(x=>x.connection.platform===platform);
          const vms=entries.flatMap(x=>x.hosts.flatMap(h=>h.vms));
          return <button key={platform} onClick={()=>onShowVms('all',platform)}>{PLATFORM_LABELS[platform]} · {fmt(vms.length)} VMs{entries.some(x=>x.simulated)&&' (simuladas)'}{entries.some(x=>x.error)&&' · parcial'}</button>;
        })}
        {docker.configured>0&&<button onClick={onOpenDocker}>Docker · {fmt(docker.configured)} servidor(es)</button>}
      </div>}
      <h3>Conexões</h3>
      <ul className="plain">
        {(data?.connections??[]).map((x) => (
          <li key={x.id}>{x.name} <small>({PLATFORM_LABELS[x.platform]})</small> <StatusBadge status={x.status} /></li>
        ))}
      </ul>
      <h3>Recursos</h3>
      {!data?.metrics.length ? <p className="muted">Nenhuma métrica fornecida.</p> : (
        <table>
          <thead><tr><th>Recurso</th><th>Usado</th><th>Total</th><th>Fonte</th><th>Coletado em</th></tr></thead>
          <tbody>
            {data.metrics.map((m) => (
              <tr key={m.name}>
                <td>{METRIC_LABELS[m.name]}</td>
                <td>{fmt(m.used)} {m.unit}</td><td>{fmt(m.total)} {m.unit}</td>
                <td>{m.source}{m.estimated ? ' (estimado)' : ''}</td>
                <td>{new Date(m.timestamp).toLocaleString('pt-BR')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
