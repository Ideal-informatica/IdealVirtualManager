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
