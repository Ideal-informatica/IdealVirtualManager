import { afterEach,expect,it,vi } from 'vitest';
import type { DatastoreProgress } from '@ivm/core';
import { createEsxiTransferMeter } from './esxi-transfer-meter';

afterEach(()=>vi.useRealTimers());

const upload:DatastoreProgress={phase:'Importando OVF/OVA',item:'disk.vmdk',transferred:0,total:200_000_000,transferDirection:'upload'};

it('mede bytes por segundo, calcula ETA e zera velocidade quando o fluxo para',()=>{
  vi.useFakeTimers();
  const send=vi.fn<(p:DatastoreProgress)=>void>();
  const meter=createEsxiTransferMeter(send,Date.now);
  try{
    meter.update(upload);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:undefined,remainingSeconds:undefined}));
    meter.update({...upload,transferred:50_000_000});
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:50_000_000,remainingSeconds:3,transferDirection:'upload'}));
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:0,remainingSeconds:undefined}));
    meter.update({...upload,transferred:100_000_000});
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:50_000_000,remainingSeconds:2}));
  }finally{meter.dispose();}
  expect(vi.getTimerCount()).toBe(0);
});
it('reinicia sua amostragem por etapa/direção, não mistura download com upload e encerra ao finalizar',()=>{
  vi.useFakeTimers();
  const send=vi.fn<(p:DatastoreProgress)=>void>();
  const meter=createEsxiTransferMeter(send,Date.now);
  try{
    const download:DatastoreProgress={...upload,phase:'Preparando OVA remoto',transferDirection:'download'};
    meter.update(download);
    meter.update({...download,transferred:100_000_000});
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:100_000_000,transferDirection:'download'}));
    meter.update(upload);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:undefined,transferDirection:'upload'}));
    meter.update({...upload,transferred:70_000_000,total:null});
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:70_000_000,remainingSeconds:undefined}));
    meter.update({phase:'Finalizando importação',item:'vm',transferred:70_000_000,total:70_000_000,finalizing:true});
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({bytesPerSecond:undefined,remainingSeconds:undefined,finalizing:true}));
    expect(vi.getTimerCount()).toBe(0);
    const count=send.mock.calls.length;vi.advanceTimersByTime(2000);expect(send).toHaveBeenCalledTimes(count);
  }finally{meter.dispose();}
});
it('preserva progresso cumulativo entre discos e envia 100% sem esperar o próximo segundo',()=>{
  vi.useFakeTimers();
  const send=vi.fn<(p:DatastoreProgress)=>void>();
  const meter=createEsxiTransferMeter(send,Date.now);
  try{
    meter.update(upload);
    meter.update({...upload,transferred:50_000_000});
    vi.advanceTimersByTime(1000);
    meter.update({...upload,item:'disk2.vmdk',transferred:50_000_000});
    meter.update({...upload,item:'disk2.vmdk',transferred:100_000_000});
    vi.advanceTimersByTime(500);
    meter.update({...upload,item:'disk2.vmdk',transferred:200_000_000});
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({transferred:200_000_000,remainingSeconds:0,bytesPerSecond:300_000_000}));
  }finally{meter.dispose();}
});
