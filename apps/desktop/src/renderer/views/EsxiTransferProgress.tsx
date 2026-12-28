import { useEffect, useState } from 'react';
import type { EsxiDatastoreProgress } from '@ivm/shared';
import './datastore.css';

const format=(n:number,digits:number)=>n.toLocaleString('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits});
function transferBytes(n:number){
  if(n<1000)return format(n,0)+' B';
  if(n<1e6)return format(n/1000,1)+' KB';
  if(n<1e9)return format(n/1e6,1)+' MB';
  return format(n/1e9,2)+' GB';
}
function rateLabel(rate:number|undefined){return rate===undefined?'Calculando…':format(rate/1e6,1)+' MB/s';}

function duration(seconds:number){
  const s=Math.max(0,Math.ceil(seconds));
  return s>=3600?Math.floor(s/3600)+' h '+Math.floor(s%3600/60)+' min':s>=60?Math.floor(s/60)+' min '+s%60+' s':s+' s';
}
export function EsxiTransferProgress({progress,fallback,cancel,onCancel,cancelError}:{
  progress?:EsxiDatastoreProgress;fallback:string;cancel?:boolean;onCancel?:()=>void;cancelError?:string;
}){
  const [started]=useState(Date.now);
  const [clock,setClock]=useState(Date.now);
  const phase=progress?.phase??fallback;
  const [steps,setSteps]=useState([{at:Date.now(),phase}]);
  useEffect(()=>{const t=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(t);},[]);
  useEffect(()=>{setSteps(old=>old.at(-1)?.phase===phase?old:[...old,{at:Date.now(),phase}]);},[phase]);
  const rate=progress?.bytesPerSecond;
  const pct=progress?.total!=null&&progress.total>0?Math.min(100,Math.floor(progress.transferred/progress.total*1000)/10):null;
  const direction=progress?.transferDirection;
  const initializing=progress?.initializationProgress!==undefined;
  const initPct=progress?.initializationProgress;
  const slow=initializing&&clock-(steps.at(-1)?.at??started)>=120000;
  return <div className="ds-progress ds-transfer-meter" role="status">
    <strong>{cancel?'Cancelando…':progress?.phase??fallback}</strong>
    <span className="muted">Tempo total: {duration(Math.floor((clock-started)/1000))} · Etapa: {duration(Math.floor(Math.max(0,clock-(steps.at(-1)?.at??started))/1000))}</span>
    {progress&&<><span className="ds-transfer-item">{progress.item}</span>
      <progress aria-label={initializing?"Preparação no ESXi":"Progresso da transferência"} {...(initializing?initPct!=null?{max:100,value:initPct}:{}:pct!==null?{max:progress.total!,value:Math.min(progress.total!,progress.transferred)}:{})}/>
      {initializing?<div className="ds-transfer-stats"><span>{initPct==null?'Preparação nativa em andamento':'Preparação no ESXi: '+initPct+'%'}</span><span>Transferência ainda não iniciada</span></div>:<><div className="ds-transfer-stats"><span>{transferBytes(progress.transferred)}{progress.total!==null?' / '+transferBytes(progress.total):''}</span>
        {pct!==null&&<strong className="ds-transfer-percent">{format(pct,1)}%</strong>}</div>
        {direction&&!progress.finalizing&&<div className="ds-transfer-metrics">
          <div className={'ds-transfer-metric'+(direction==='upload'?' is-active':'')}>
            <span>↑ UP · Envio</span><strong aria-label="Velocidade de envio">{direction==='upload'?rateLabel(rate):'—'}</strong><small>PC → ESXi</small>
          </div>
          <div className={'ds-transfer-metric'+(direction==='download'?' is-active':'')}>
            <span>↓ DOWN · Recebimento</span><strong aria-label="Velocidade de recebimento">{direction==='download'?rateLabel(rate):'—'}</strong><small>ESXi → PC</small>
          </div>
          <div className="ds-transfer-metric ds-transfer-eta">
            <span>Tempo restante estimado</span><strong>{progress.remainingSeconds!==undefined?duration(progress.remainingSeconds):'—'}</strong>
            <small>{progress.total===null?'Tamanho total desconhecido':rate===0&&progress.transferred<progress.total?'Sem transferência neste instante':progress.remainingSeconds===undefined?'Aguardando medição':'Na etapa atual'}</small>
          </div>
        </div>}</>}
      {slow&&<small className="muted">O ESXi continua preparando a VM. Consulte as tarefas do servidor; você pode aguardar ou cancelar.</small>}</>}
    <div className="ds-phase-log" aria-label="Etapas da operação">{steps.map((step,i)=><div key={i}><time>{new Date(step.at).toLocaleTimeString('pt-BR')}</time> {step.phase}</div>)}</div>
    {onCancel&&<footer><button className="danger" disabled={cancel||progress?.finalizing} onClick={onCancel}>{cancel?'Cancelando…':'Cancelar importação'}</button></footer>}
    {cancelError&&<p role="alert" className="error-text">{cancelError}</p>}
  </div>;
}
