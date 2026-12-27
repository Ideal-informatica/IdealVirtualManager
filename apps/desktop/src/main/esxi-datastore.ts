import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { ValidationError, type DatastoreProgress, type EsxiDeploymentOptions } from '@ivm/core';
import type { EsxiPackageSource } from '@ivm/provider-esxi';
import type { IvmService } from '@ivm/service';
import { IPC_EVENTS, type EsxiPackageSelection } from '@ivm/shared';
import type { EsxiImportHistory } from './esxi-import-history';
import type { SenderLike } from './console-hub';

interface Dialogs {
  chooseUploadFiles():Promise<{canceled:boolean;filePaths:string[]}>;
  chooseVmPackage?(defaultPath?:string):Promise<{canceled:boolean;filePaths:string[]}>;
  chooseDownloadPath(name:string):Promise<{canceled:boolean;filePath?:string}>;
}
const object=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw new ValidationError('Solicitação de datastore inválida.');
  return v as Record<string,unknown>;
};
const string=(v:unknown,max=2048)=>{
  // eslint-disable-next-line no-control-regex
  if(typeof v!=='string'||v.length>max||/[\u0000-\u001f\u007f]/.test(v))throw new ValidationError('Campo de datastore inválido.');
  return v;
};
function confirmed(v:unknown){if(v!==true)throw new ValidationError('Confirme a operação antes de continuar.');}
function deployment(v:unknown):EsxiDeploymentOptions{
  const o=object(v);const provisioning=o.provisioning;
  if(provisioning!=='thin'&&provisioning!=='thick')throw new ValidationError('Provisionamento inválido.');
  if(o.ignoreIso!==undefined&&typeof o.ignoreIso!=='boolean')throw new ValidationError('Opção de ISO inválida.');
  if(!Array.isArray(o.networks)||o.networks.length>128)throw new ValidationError('Mapeamento de redes inválido.');
  return {datastoreId:string(o.datastoreId,256),name:string(o.name,80),provisioning,
    networks:o.networks.map(v=>{const m=object(v);return {source:string(m.source,512),networkId:string(m.networkId,256)};}),...(o.ignoreIso===undefined?{}:{ignoreIso:o.ignoreIso})};
}

/** Local files come from a native dialog or an opaque id in local history. */
export function createEsxiDatastoreHandler(service:IvmService,dialogs:()=>Dialogs,history?:EsxiImportHistory) {
  const running=new WeakMap<SenderLike,Map<string,{connectionId:string;controller:AbortController;finalizing:boolean}>>();
  const selected=new WeakMap<SenderLike,Map<string,{connectionId:string;source:EsxiPackageSource;expires:number}>>();
  return async (owner:SenderLike,payload:unknown)=>{
    const req=object(payload),id=string(req.connectionId,256);
    if(!id)throw new ValidationError('Conexão ESXi inválida.');
    const action=string(req.action,32);
    let lastProgress=0,phase='',sampleTime=0,sampleBytes=0,rate=0;
    const progress=(p:DatastoreProgress)=>{
      const now=performance.now(),changed=p.phase!==phase||p.transferred<sampleBytes;
      if(changed){phase=p.phase;sampleTime=now;sampleBytes=p.transferred;rate=0;}
      if(!changed&&!p.finalizing&&now-lastProgress<250&&p.transferred!==p.total)return;
      const elapsed=now-sampleTime;
      if(elapsed>=250&&p.transferred>=sampleBytes){
        const instant=(p.transferred-sampleBytes)*1000/elapsed;
        rate=rate?rate*0.65+instant*0.35:instant;
        sampleTime=now;sampleBytes=p.transferred;
      }
      lastProgress=now;
      if(!owner.isDestroyed?.())owner.send(IPC_EVENTS.esxiDatastoreProgress,{connectionId:id,...p,
        ...(rate>0&&!p.finalizing?{bytesPerSecond:rate,...(p.total!==null?{remainingSeconds:Math.max(0,Math.ceil((p.total-p.transferred)/rate))}:{})}:{})});
    };
    const store=()=>string(req.datastoreId,256),path=()=>string(req.path);
    const remember=async(source:EsxiPackageSource):Promise<EsxiPackageSelection>=>{
      const info=await service.esxiDatastore(id,'inspect',false,false,p=>p.datastores.inspect(source));
      const token=randomUUID();
      let map=selected.get(owner);if(!map){map=new Map();selected.set(owner,map);}
      for(const [key,value] of map)if(value.connectionId===id||value.expires<Date.now())map.delete(key);
      if(map.size>=20)map.clear();
      map.set(token,{connectionId:id,source,expires:Date.now()+30*60*1000});
      if(source.kind==='local')history?.record(source.path);
      return {...info,token,origin:source.kind,...(source.kind==='datastore'?{datastoreId:source.datastoreId,path:source.path}:{})};
    };
    switch(action){
      case 'serverTasks':return service.esxiDatastore(id,action,false,false,p=>p.datastores.recentTasks());
      case 'tasks':return service.listEsxiTasks(id);
      case 'hostMetrics':return service.esxiDatastore(id,action,false,false,p=>p.datastores.hostMetrics());
      case 'importStores':return service.esxiDatastore(id,action,false,false,p=>p.datastores.importStores());
      case 'hostInfo':return service.esxiDatastore(id,action,false,false,p=>p.datastores.hostInfo());
      case 'stores':return service.esxiDatastore(id,action,false,false,p=>p.datastores.listStores());
      case 'networks':return service.esxiDatastore(id,action,false,false,p=>p.listNetworks());
      case 'browse':return service.esxiDatastore(id,action,false,false,p=>p.datastores.browse(store(),path()));
      case 'mkdir':
        confirmed(req.confirmed);return service.esxiDatastore(id,action,true,true,p=>p.datastores.mkdir(store(),path(),string(req.name,255)),{target:string(req.name,255)});
      case 'upload':{
        confirmed(req.confirmed);
        const selection=await dialogs().chooseUploadFiles();
        if(selection.canceled||!selection.filePaths.length)return null;
        if(selection.filePaths.length>1000)throw new ValidationError('Envie até 1000 arquivos por vez.');
        return service.esxiDatastore(id,action,true,true,(p,report)=>p.datastores.upload(store(),path(),selection.filePaths,event=>{progress(event);report?.(event);}),{target:path()||"Raiz do datastore"});
      }
      case 'download':{
        const name=basename(path());if(!name)throw new ValidationError('Selecione um arquivo para baixar.');
        const selection=await dialogs().chooseDownloadPath(name);
        if(selection.canceled||!selection.filePath)return null;
        return service.esxiDatastore(id,action,false,true,(p,report)=>p.datastores.download(store(),path(),selection.filePath!,event=>{progress(event);report?.(event);}),{target:name});
      }
      case 'recentLocal':return history?.list()??[];
      case 'removeRecent':history?.remove(string(req.recentId,64));return history?.list()??[];
      case 'selectRecent':{
        const local=history?.resolve(string(req.recentId,64));
        if(!local)throw new ValidationError('Arquivo não encontrado no histórico. Selecione-o novamente.');
        return remember({kind:'local',path:local});
      }
      case 'selectLocal':{
        const dialog=dialogs();
        const selection=await (dialog.chooseVmPackage?.(history?.defaultPath())??dialog.chooseUploadFiles());
        if(selection.canceled||!selection.filePaths.length)return null;
        if(selection.filePaths.length!==1)throw new ValidationError('Selecione apenas um arquivo VMX, OVF ou OVA.');
        history?.rememberFolder(selection.filePaths[0]!);
        return remember({kind:'local',path:selection.filePaths[0]!});
      }
      case 'inspectRemote':return remember({kind:'datastore',datastoreId:store(),path:path()});
      case 'cancelDeploy':{
        const active=running.get(owner)?.get(string(req.token,64));
        if(!active||active.connectionId!==id)throw new ValidationError('Não há importação ativa nesta janela.');
        if(active.finalizing)throw new ValidationError('O ESXi já está finalizando a importação. Aguarde o resultado.');
        active.controller.abort(new ValidationError('Importação cancelada pelo usuário.'));
        return null;
      }
      case 'deploy':{
        confirmed(req.confirmed);const options=deployment(req.options);
        const token=string(req.token,64),map=selected.get(owner),source=map?.get(token);
        if(!source||source.connectionId!==id||source.expires<Date.now())throw new ValidationError('Selecione novamente a origem da máquina.');
        map!.delete(token);
        const controller=new AbortController();
        const active={connectionId:id,controller,finalizing:false};
        let jobs=running.get(owner);if(!jobs){jobs=new Map();running.set(owner,jobs);}jobs.set(token,active);
        try{
          const result=await service.esxiDatastore(id,action,true,true,(p,report)=>p.datastores.deploy(source.source,options,event=>{
            if(event.finalizing)active.finalizing=true;
            progress(event);report?.(event);
          },controller.signal),{target:options.name,signal:controller.signal});
          if(source.source.kind==='local'&&!result.cancelled)history?.record(source.source.path,true);
          return result;
        }catch(e){
          if(controller.signal.aborted&&e===controller.signal.reason)return {cancelled:true,message:'Importação cancelada.',warnings:['Confira as tarefas e o datastore antes de repetir. Nenhum arquivo de origem foi alterado.']};
          throw e;
        }finally{jobs.delete(token);}
      }
      default:throw new ValidationError('Operação de datastore desconhecida.');
    }
  };
}
