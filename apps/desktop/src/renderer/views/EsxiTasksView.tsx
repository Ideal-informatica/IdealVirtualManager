import { useEffect, useState } from 'react';
import type { EsxiTaskEntry } from '@ivm/core';
import type { ConnectionDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import './datastore.css';

const names:Record<string,string>={
  'datastore.deploy':'Importar VM','datastore.upload':'Enviar arquivos','datastore.download':'Baixar arquivo','datastore.mkdir':'Criar pasta',
  'vm.edit':'Editar VM','vm.power:power_on':'Ligar VM','vm.power:power_off_forced':'Desligar VM','vm.power:suspend':'Suspender VM','vm.power:shutdown_guest':'Desligar convidado','vm.power:reboot':'Reiniciar convidado',
  'snapshot.create':'Criar snapshot','snapshot.revert':'Restaurar snapshot','snapshot.delete':'Excluir snapshot',
};
const states:Record<EsxiTaskEntry['state'],string>={queued:'Na fila',running:'Em execução',succeeded:'Concluída',failed:'Falhou',cancelled:'Cancelada',unknown:'Não confirmado'};
const datetime=(at:string|undefined)=>at?new Date(at).toLocaleString('pt-BR'):'—';
function elapsed(e:EsxiTaskEntry,now:number){
  if(e.state==='unknown'&&!e.finishedAt)return '—';
  const secs=Math.max(0,Math.floor(((e.finishedAt?Date.parse(e.finishedAt):now)-Date.parse(e.startedAt))/1000));
  return [Math.floor(secs/3600),Math.floor(secs%3600/60),secs%60].map(n=>String(n).padStart(2,'0')).join(':');
}
export function EsxiTasksView({connection}:{connection:ConnectionDTO}){
  const [rows,setRows]=useState<EsxiTaskEntry[]>([]);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [selected,select]=useState<string>();
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    let alive=true,timer:ReturnType<typeof setTimeout>|undefined;
    async function poll(){
      let interval=1000;
      try{
        if(!window.ivm.esxiDatastore)throw new Error('Histórico de tarefas indisponível.');
        const result=await unwrap(window.ivm.esxiDatastore({action:'tasks',connectionId:connection.id}));
        if(!Array.isArray(result)||!result.every(r=>'state' in r&&'log' in r))throw new Error('O histórico de tarefas não está disponível.');
        if(alive){setRows(result as EsxiTaskEntry[]);setError('');}
      }catch(e){interval=5000;if(alive)setError(errorMessage(e));}
      finally{if(alive){setLoading(false);timer=setTimeout(()=>void poll(),interval);}}
    }
    void poll();
    const clock=setInterval(()=>setNow(Date.now()),1000);
    return()=>{alive=false;if(timer)clearTimeout(timer);clearInterval(clock);};
  },[connection.id]);
  const current=rows.find(e=>e.id===selected)??rows.find(e=>e.state==='running')??rows[0];
  return <section className="esxi-tasks" aria-label="Tarefas do IVM">
    <div className="esxi-info-toolbar"><h3>Tarefas recentes</h3><span className="muted">{rows.filter(e=>e.state==='running'||e.state==='queued').length} em andamento · {rows.length} registradas</span></div>
    <p className="muted">Operações iniciadas pelo IVM neste servidor. Selecione uma tarefa para consultar o registro de execução.</p>
    {error&&<p role="alert" className="error-text">{error}</p>}
    {loading&&<p role="status">Consultando histórico…</p>}
    <div className="esxi-task-table"><table><thead><tr><th>Operação</th><th>Destino</th><th>Estado</th><th>Início</th><th>Fim</th><th>Duração</th></tr></thead><tbody>
      {rows.map(e=><tr key={e.id} className={current?.id===e.id?'esxi-task-selected':''} onClick={()=>select(e.id)}>
        <td><button className="vm-link" onClick={()=>select(e.id)}>{names[e.action]??e.action}</button></td><td>{e.target}</td>
        <td><span className={'esxi-task-state task-'+e.state}>{states[e.state]}</span>{e.state==='running'&&e.progress?.total!=null&&e.progress.total>0&&<progress aria-label="Progresso da tarefa" max={e.progress.total} value={e.progress.transferred}/>}</td>
        <td>{datetime(e.startedAt)}</td><td>{datetime(e.finishedAt)}</td><td>{elapsed(e,now)}</td>
      </tr>)}
      {!loading&&!rows.length&&<tr><td colSpan={6} className="muted">Nenhuma tarefa registrada.</td></tr>}
    </tbody></table></div>
    {current&&<section className="esxi-host-card"><h3>Registro de execução · {names[current.action]??current.action}</h3>
      {current.progress&&<p className="muted">{current.progress.phase} · {current.progress.item}</p>}
      <div className="ds-phase-log" aria-label="Log da tarefa">{current.log.map((line,i)=><div key={i}><time>{datetime(line.at)}</time> {line.message}</div>)}</div>
    </section>}
  </section>;
}
