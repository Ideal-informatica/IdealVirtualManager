import { useEffect, useState } from 'react';
import type { EsxiServerTask, EsxiServerTasks } from '@ivm/core';
import type { ConnectionDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import './datastore.css';

const names:Record<string,string>={
  powerOn:'Ligar VM',powerOff:'Desligar VM',suspend:'Suspender VM',reconfigVm:'Reconfigurar VM',reconfigure:'Reconfigurar VM',
  rename:'Renomear',createSnapshot:'Criar snapshot',removeSnapshot:'Excluir snapshot',removeAllSnapshots:'Excluir snapshots',
  revertToSnapshot:'Restaurar snapshot',registerVm:'Registrar VM',createVm:'Criar VM',destroy:'Excluir',relocate:'Migrar VM',
  importVApp:'Importar appliance',searchDatastore:'Consultar datastore',search:'Consultar datastore',
  copyDatastoreFile:'Copiar arquivo',moveDatastoreFile:'Mover arquivo',deleteDatastoreFile:'Excluir arquivo',
};
const operation=(id:string)=>{const key=id.split('.').at(-1)?.replace(/_Task$/i,'')??id;return Object.entries(names).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1]??id;};
const states:Record<EsxiServerTask['state'],string>={queued:'Na fila',running:'Em execução',succeeded:'Concluída',failed:'Falhou',cancelled:'Cancelada',unknown:'Desconhecido'};
const date=(at:string|null)=>at?new Date(at).toLocaleString('pt-BR'):'—';
const time=(at:string|null)=>at?new Date(at).toLocaleTimeString('pt-BR'):'—';
const active=(t:EsxiServerTask)=>t.state==='running'||t.state==='queued';
const order=(a:EsxiServerTask,b:EsxiServerTask)=>Number(active(b))-Number(active(a))||Date.parse(b.queueTime??b.startedAt??'1970-01-01')-Date.parse(a.queueTime??a.startedAt??'1970-01-01');
function readVisible(){try{return localStorage.getItem('ivm.esxi.tasks.visible')!=='false';}catch{return true;}}
export function EsxiTasksView({connection}:{connection:ConnectionDTO}){
  const [visible,setVisible]=useState(readVisible);
  const [data,setData]=useState<EsxiServerTasks>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const available=connection.enabled&&connection.tlsStatus==='trusted';
  const id=connection.id;
  useEffect(()=>{
    try{localStorage.setItem('ivm.esxi.tasks.visible',String(visible));}catch{/* preference unavailable */}
  },[visible]);
  useEffect(()=>{
    let alive=true,timer:ReturnType<typeof setTimeout>|undefined;
    if(!available){setData(undefined);setError('Confirme a conexão para consultar tarefas do ESXi.');setLoading(false);return;}
    async function poll(){
      let interval=visible?1500:5000;
      try{
        if(!window.ivm.esxiDatastore)throw new Error('Tarefas nativas indisponíveis.');
        const result=await unwrap(window.ivm.esxiDatastore({action:'serverTasks',connectionId:id}));
        if(!result||typeof result!=='object'||!('tasks' in result)||!Array.isArray(result.tasks))throw new Error('O ESXi não disponibilizou as tarefas recentes.');
        if(alive){setData(result);setError('');}
      }catch(e){interval=5000;if(alive)setError(errorMessage(e));}
      finally{if(alive){setLoading(false);timer=setTimeout(()=>void poll(),interval);}}
    }
    void poll();
    return()=>{alive=false;if(timer)clearTimeout(timer);};
  },[id,available,visible]);
  const rows=[...(data?.tasks??[])].sort(order);
  return <section className={'ssh-log-panel esxi-task-panel'+(!visible?' is-collapsed':'')} aria-label="Tarefas recentes do ESXi">
    <header className="ivm-status">
      <strong>Tarefas recentes</strong>
      <span className="esxi-task-server">{connection.name}</span>
      <span>{rows.filter(active).length} em andamento</span>
      <span className={error?'error-text':'esxi-task-updated'} title={error||undefined}>{error?'Sem atualização':data?'Atualizado '+time(data.observedAt):'Consultando ESXi…'}</span>
      <div className="ivm-log-actions">
        <button type="button" aria-expanded={visible} aria-label={visible?'Ocultar tarefas':'Mostrar tarefas'} onClick={()=>setVisible(v=>!v)}>{visible?'Ocultar tarefas':'Mostrar tarefas'} <b>{rows.length}</b></button>
      </div>
    </header>
    {visible&&<div className="esxi-task-scroll">
      {error&&<p className="esxi-task-error" role="status">{error}{data?' · Exibindo última consulta.':''}</p>}
      <table aria-label="Tarefas nativas do servidor ESXi"><thead><tr><th>Tarefa</th><th>Destino</th><th>Estado</th><th>Usuário</th><th>Início</th><th>Fim</th></tr></thead><tbody>
        {rows.map(t=><tr key={t.id} title={t.message??t.descriptionId}>
          <td>{operation(t.descriptionId)}</td><td>{t.target??'—'}</td>
          <td><span className={'esxi-task-state task-'+t.state}>{states[t.state]}</span>
            {active(t)&&t.progress!==null&&<span className="esxi-native-progress"><progress aria-label="Progresso da tarefa" max={100} value={t.progress}/>{t.progress}%</span>}
            {t.message&&<small className="esxi-task-detail">{t.message}</small>}</td>
          <td>{t.user??'—'}</td><td title={date(t.startedAt??t.queueTime)}>{time(t.startedAt??t.queueTime)}</td><td title={date(t.finishedAt)}>{time(t.finishedAt)}</td>
        </tr>)}
        {!rows.length&&<tr><td colSpan={6} className="muted">{loading?'Consultando TaskManager…':error?'Tarefas indisponíveis.':'Nenhuma tarefa recente no servidor.'}</td></tr>}
      </tbody></table>
    </div>}
  </section>;
}
