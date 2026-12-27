import type { EsxiDatastoreProgress } from '@ivm/shared';
import { datastoreBytes } from './EsxiDeploymentDialog';

function duration(seconds:number){
  const s=Math.max(0,Math.ceil(seconds));
  return s>=3600?Math.floor(s/3600)+' h '+Math.floor(s%3600/60)+' min':s>=60?Math.floor(s/60)+' min '+s%60+' s':s+' s';
}
export function EsxiTransferProgress({progress,fallback,cancel,onCancel,cancelError}:{
  progress?:EsxiDatastoreProgress;fallback:string;cancel?:boolean;onCancel?:()=>void;cancelError?:string;
}){
  const rate=progress?.bytesPerSecond;
  const pct=progress?.total!=null&&progress.total>0?Math.min(100,Math.floor(progress.transferred/progress.total*100)):null;
  return <div className="ds-progress ds-transfer-meter" role="status">
    <strong>{cancel?'Cancelando…':progress?.phase??fallback}</strong>
    {progress&&<><span className="ds-transfer-item">{progress.item}</span>
      <progress aria-label="Progresso da transferência" {...(pct!==null?{max:progress.total!,value:progress.transferred}:{})}/>
      <div className="ds-transfer-stats"><span>{datastoreBytes(progress.transferred)}{progress.total!==null?' / '+datastoreBytes(progress.total):''}{pct!==null?' · '+pct+'%':''}</span>
        {rate!=null&&rate>0&&!progress.finalizing&&<span>{(rate/1e6).toFixed(1)} MB/s · {(rate*8/1e6).toFixed(1)} Mbit/s</span>}
        {progress.remainingSeconds!==undefined&&!progress.finalizing&&<span>Restante: {duration(progress.remainingSeconds)}</span>}</div></>}
    {onCancel&&<footer><button className="danger" disabled={cancel||progress?.finalizing} onClick={onCancel}>{cancel?'Cancelando…':'Cancelar importação'}</button></footer>}
    {cancelError&&<p role="alert" className="error-text">{cancelError}</p>}
  </div>;
}
