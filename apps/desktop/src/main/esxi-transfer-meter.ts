import type { DatastoreProgress } from '@ivm/core';

const SAMPLE_MS=1000;

/** Measures the actual byte counter of one transfer stage, never host-wide traffic.
 * Emits even when the stream stops producing chunks, so a stalled transfer cannot
 * keep displaying its previous throughput or an outdated time estimate. */
export function createEsxiTransferMeter(send:(p:DatastoreProgress)=>void,now=()=>performance.now()){
  let latest:DatastoreProgress|undefined, timer:ReturnType<typeof setInterval>|undefined;
  let sampleTime=0,sampleBytes=0,rate:number|undefined,lastSent=0;
  const clear=()=>{if(timer!==undefined){clearInterval(timer);timer=undefined;}};
  function publish(){
    if(!latest)return;
    const p=latest;
    const remaining=p.total===null?null:Math.max(0,p.total-p.transferred);
    const remainingSeconds=p.transferDirection&&!p.finalizing&&remaining!==null&&rate!==undefined
      ?remaining===0?0:rate>0?Math.ceil(remaining/rate):undefined:undefined;
    lastSent=now();
    send({...p,bytesPerSecond:p.transferDirection&&!p.finalizing?rate:undefined,remainingSeconds});
  }
  function sample(){
    if(!latest)return;
    const t=now(),elapsed=t-sampleTime;
    if(elapsed<=0)return;
    rate=Math.max(0,latest.transferred-sampleBytes)*1000/elapsed;
    sampleTime=t;sampleBytes=latest.transferred;
    publish();
  }
  function update(p:DatastoreProgress){
    const changed=!latest||latest.phase!==p.phase||latest.transferDirection!==p.transferDirection||
      latest.finalizing!==p.finalizing||p.transferred<latest.transferred;
    latest=p;
    if(changed){
      clear();rate=undefined;sampleTime=now();sampleBytes=p.transferred;
      publish();
      if(p.transferDirection&&!p.finalizing)timer=setInterval(sample,SAMPLE_MS);
      return;
    }
    if(p.transferDirection&&!p.finalizing){
      // Report the last byte immediately rather than waiting for another sample.
      if(p.total!==null&&p.transferred>=p.total&&sampleBytes<p.transferred){
        if(now()-sampleTime>=250)sample();else publish();
      }
    }else if(now()-lastSent>=250||p.finalizing)publish();
  }
  return {update,dispose:clear};
}
