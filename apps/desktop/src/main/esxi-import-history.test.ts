import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { EsxiImportHistory } from './esxi-import-history';
import { createEsxiDatastoreHandler } from './esxi-datastore';

it('persiste pasta e histórico, autoriza origem apenas pelo id conhecido e marca importações bem-sucedidas',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ivm-import-history-'));
  try{
    const folder=join(dir,'backups');mkdirSync(folder);
    const file=join(folder,'saved.ova');writeFileSync(file,'test');
    const service={esxiDatastore:vi.fn(async(_id:string,_action:string,_write:boolean,_exclusive:boolean,fn:(p:unknown)=>unknown)=>fn({datastores:{
      inspect:vi.fn(async()=>({name:'saved.ova',format:'ova',networks:[]})),
      deploy:vi.fn(async()=>({message:'Importada',warnings:[]})),
    }}))};
    const select=vi.fn(async()=>({canceled:false,filePaths:[file]}));
    const dialogs=()=>({chooseVmPackage:select,chooseUploadFiles:select,chooseDownloadPath:vi.fn(async()=>({canceled:true}))});
    const owner={send:vi.fn()};
    let history=new EsxiImportHistory(dir);
    let handle=createEsxiDatastoreHandler(service as never,dialogs,history);
    await handle(owner,{connectionId:'c1',action:'selectLocal'});
    expect(select).toHaveBeenCalledWith(undefined);
    history=new EsxiImportHistory(dir);handle=createEsxiDatastoreHandler(service as never,dialogs,history);
    expect(history.defaultPath()).toBe(folder);
    const recent=history.list()[0]!;
    expect(recent.name).toBe('saved.ova');
    await expect(handle(owner,{connectionId:'c1',action:'selectRecent',recentId:file})).rejects.toThrow(/histórico/);
    const selected=await handle(owner,{connectionId:'c1',action:'selectRecent',recentId:recent.id}) as {token:string};
    expect(select).toHaveBeenCalledTimes(1);
    await handle(owner,{connectionId:'c1',action:'deploy',confirmed:true,token:selected.token,options:{name:'New VM',datastoreId:'c1:ds',provisioning:'thin',networks:[],ignoreIso:true}});
    expect(new EsxiImportHistory(dir).list()[0]?.importedAt).toBeTruthy();
    await handle(owner,{connectionId:'c1',action:'selectLocal'});
    expect(select).toHaveBeenLastCalledWith(folder);
    await handle(owner,{connectionId:'c1',action:'removeRecent',recentId:recent.id});
    expect(new EsxiImportHistory(dir).list()).toEqual([]);
    expect(existsSync(file)).toBe(true);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('cancela apenas o deploy do próprio renderer e aguarda o encerramento antes de liberar',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ivm-cancel-'));
  try{
    const file=join(dir,'machine.ova');writeFileSync(file,'test');
    const history=new EsxiImportHistory(dir);
    let signal:AbortSignal|undefined;
    const service={esxiDatastore:vi.fn(async(_id:string,_action:string,_write:boolean,_exclusive:boolean,fn:(p:unknown)=>unknown)=>fn({datastores:{
      inspect:async()=>({name:'machine.ova',format:'ova',networks:[]}),
      deploy:async(_source:unknown,_options:unknown,_progress:unknown,s:AbortSignal)=>new Promise((_resolve,reject)=>{
        signal=s;s.addEventListener('abort',()=>reject(s.reason),{once:true});
      }),
    }}))};
    const selection=async()=>({canceled:false,filePaths:[file]});
    const handle=createEsxiDatastoreHandler(service as never,()=>({chooseVmPackage:selection,chooseUploadFiles:selection,chooseDownloadPath:async()=>({canceled:true})}),history);
    const owner={send:vi.fn()},other={send:vi.fn()};
    const selected=await handle(owner,{connectionId:'c1',action:'selectLocal'}) as {token:string};
    const pending=handle(owner,{connectionId:'c1',action:'deploy',confirmed:true,token:selected.token,options:{name:'Nova VM',datastoreId:'c1:ds',provisioning:'thin',networks:[]}});
    const cancel={connectionId:'c1',action:'cancelDeploy',token:selected.token};
    await expect(handle(other,cancel)).rejects.toThrow(/Não há importação ativa/);
    await expect(handle(owner,{...cancel,connectionId:'c2'})).rejects.toThrow(/Não há importação ativa/);
    expect(signal?.aborted).toBe(false);
    await handle(owner,cancel);
    expect(await pending).toMatchObject({cancelled:true});
    expect(history.list()[0]?.importedAt).toBeUndefined();
    await expect(handle(owner,cancel)).rejects.toThrow(/Não há importação ativa/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
