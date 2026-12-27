import { setTimeout as wait } from 'node:timers/promises';
import { redactString } from '@ivm/security';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdtemp, realpath, rm, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PermissionError, ProviderUnavailableError, TimeoutError, ValidationError, type DatastoreEntry,
  type DatastoreProgress, type EsxiDatastore, type EsxiDeploymentOptions, type EsxiDeploymentResult, type EsxiHostInfo, type EsxiHostMetrics, type EsxiServerTask, type EsxiServerTasks, type VmPackageInfo } from '@ivm/core';
import type { VimClient } from './vim-client';
import { asArray, esc, get, str, text, deepFind, isMoRef, isNfcLeaseRef } from './xml';
import { childPath, datastorePath, descriptorFile, fileName, inspectVmxFolder, localMember, ovaIndex, ovfInfo, packageFormat,
  packageMember, parentPath, readDescriptor, regularFile, remoteOvaDescriptor, withoutIsoMedia, TRANSFER_BUFFER } from './vm-package';

type Progress=(p:DatastoreProgress)=>void;
export type EsxiPackageSource={kind:'local';path:string}|{kind:'datastore';datastoreId:string;path:string};
type Store=EsxiDatastore & {moid:string;browser:string};
const number=(x:unknown)=>{const t=text(x);const n=t===undefined?NaN:Number(t);return Number.isSafeInteger(n)&&n>=0?n:null;};
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
function requireMoid(v:string|undefined,what:string,valid=isMoRef){
  if(!v)throw new ProviderUnavailableError('O ESXi não informou '+what+'.');
  if(!valid(v))throw new ProviderUnavailableError('O ESXi informou uma referência inválida para '+what+' ('+v.length+' caracteres).');
  return v;
}
function vmName(value:string){
  if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>80||/[\\/%[\]]/.test(value))throw new ValidationError('Nome de máquina inválido.');
  return childPath('',value);
}

export class EsxiDatastoreBrowser {
  constructor(private readonly client:VimClient,private readonly connectionId:string,private readonly readOnly:boolean,private readonly poll=1000){}
  private write(){if(this.readOnly)throw new PermissionError('Conexão ESXi em modo somente leitura.');}
  private unprefix(id:string){
    if(typeof id!=='string'||!id.startsWith(this.connectionId+':'))throw new ValidationError('O datastore/rede não pertence à conexão.');
    const m=id.slice(this.connectionId.length+1);if(!isMoRef(m))throw new ValidationError('Identificador inválido.');return m;
  }
  private async direct(){const c=await this.client.serviceContent();if(c.apiType!=='HostAgent')throw new ValidationError('O explorador está disponível para conexões diretas ao host ESXi.');return c;}
  private async stores():Promise<Store[]>{
    await this.direct();
    return (await this.client.listObjects('Datastore',['name','browser','summary.capacity','summary.freeSpace','summary.accessible','summary.uncommitted'])).map(o=>({
      id:this.connectionId+':'+o.id,moid:o.id,browser:text(o.props.browser)??'',name:text(o.props.name)??o.id,
      capacity:number(o.props['summary.capacity']),freeSpace:number(o.props['summary.freeSpace']),uncommitted:number(o.props['summary.uncommitted']),accessible:text(o.props['summary.accessible'])!=='false'
    }));
  }
  async importStores():Promise<EsxiDatastore[]>{
    return (await this.stores()).map(({id,name,capacity,freeSpace,accessible})=>({id,name,capacity,freeSpace,accessible}));
  }
  private hostIds:string[]=[];
  async hostMetrics():Promise<EsxiHostMetrics>{
    await this.direct();
    const fields=['summary.quickStats.overallCpuUsage','summary.quickStats.overallMemoryUsage','runtime.bootTime','runtime.connectionState'];
    // Reuse the host references from hostInfo: no container view or datastore query on every tick.
    const objects=this.hostIds.length
      ?(await Promise.all(this.hostIds.map(id=>this.client.getObject('HostSystem',id,fields)))).filter(o=>o!==null)
      :await this.client.listObjects('HostSystem',fields);
    this.hostIds=objects.map(o=>o.id);
    return {observedAt:new Date().toISOString(),hosts:objects.map(o=>({id:this.connectionId+':'+o.id,
      cpuUsedMhz:number(o.props[fields[0]!]),memoryUsedMiB:number(o.props[fields[1]!]),
      bootTime:text(o.props[fields[2]!])??null,connectionState:text(o.props[fields[3]!])??null}))};
  }
  async listStores():Promise<EsxiDatastore[]>{
    const stores=await this.stores();
    // Some standalone ESXi releases omit summary.uncommitted. Derive it from
    // the per-datastore VM storage breakdown, never from whole-VM totals.
    const missing=new Set(stores.filter(s=>s.accessible&&s.uncommitted==null).map(s=>s.moid));
    if(missing.size){
      try{
        const vms=await this.client.listObjects('VirtualMachine',['datastore','storage.perDatastoreUsage']);
        const sums=new Map([...missing].map(id=>[id,0]));
        const unknown=new Set<string>();
        for(const vm of vms){
          const raw=vm.props['storage.perDatastoreUsage'];
          const usage=asArray(get(raw,'VirtualMachineUsageOnDatastore')??(get(raw,'datastore')?raw:undefined));
          const references=asArray(get(vm.props.datastore,'ManagedObjectReference')??vm.props.datastore).map(text).filter((id):id is string=>!!id);
          const reported=new Set<string>();
          for(const u of usage){
            const id=text(get(u,'datastore'));if(!id||!missing.has(id))continue;
            reported.add(id);
            const n=number(get(u,'uncommitted')),total=(sums.get(id)??0)+(n??0);
            if(n===null||!Number.isSafeInteger(total))unknown.add(id);else sums.set(id,total);
          }
          if(references.length){for(const id of references)if(missing.has(id)&&!reported.has(id))unknown.add(id);}
          else if(!usage.length){for(const id of missing)unknown.add(id);}
        }
        for(const s of stores)if(missing.has(s.moid)&&!unknown.has(s.moid))s.uncommitted=sums.get(s.moid)??null;
      }catch{/* Keep unknown instead of displaying a misleading zero. */}
    }
    return stores.map(({id,name,capacity,freeSpace,accessible,uncommitted})=>({id,name,capacity,freeSpace,accessible,uncommitted:accessible?uncommitted??null:null}));
  }
  async hostInfo():Promise<EsxiHostInfo>{
    const c=await this.direct();
    const fields=['name','summary.hardware.vendor','summary.hardware.model','summary.hardware.cpuModel','summary.hardware.numCpuPkgs',
      'summary.hardware.numCpuCores','summary.hardware.numCpuThreads','summary.hardware.cpuMhz','summary.hardware.memorySize',
      'summary.quickStats.overallCpuUsage','summary.quickStats.overallMemoryUsage','runtime.bootTime','runtime.inMaintenanceMode','runtime.connectionState'];
    const hosts=(await this.client.listObjects('HostSystem',fields)).map(o=>{
      const str=(name:string)=>text(o.props[name])??null, n=(name:string)=>number(o.props[name]);
      const maintenance=str('runtime.inMaintenanceMode');
      return {id:this.connectionId+':'+o.id,name:str('name')??o.id,vendor:str('summary.hardware.vendor'),model:str('summary.hardware.model'),
        cpuModel:str('summary.hardware.cpuModel'),cpuPackages:n('summary.hardware.numCpuPkgs'),cpuCores:n('summary.hardware.numCpuCores'),
        cpuThreads:n('summary.hardware.numCpuThreads'),cpuMhz:n('summary.hardware.cpuMhz'),cpuUsedMhz:n('summary.quickStats.overallCpuUsage'),
        memoryBytes:n('summary.hardware.memorySize'),memoryUsedMiB:n('summary.quickStats.overallMemoryUsage'),bootTime:str('runtime.bootTime'),
        maintenance:maintenance==='true'?true:maintenance==='false'?false:null,connectionState:str('runtime.connectionState')};
    });
    this.hostIds=hosts.map(h=>this.unprefix(h.id));
    const stores=await this.stores().catch(()=>[]);
    const storage=stores.length&&stores.every(s=>s.accessible&&s.capacity!==null&&s.freeSpace!==null)?
      {capacity:stores.reduce((n,s)=>n+s.capacity!,0),freeSpace:stores.reduce((n,s)=>n+s.freeSpace!,0)}:null;
    return {product:c.fullName,version:c.version,build:c.build,apiVersion:c.apiVersion,observedAt:new Date().toISOString(),hosts,storage};
  }
  async recentTasks():Promise<EsxiServerTasks>{
    const c=await this.direct();
    const manager=requireMoid(c.taskManager,'o gerenciador nativo de tarefas');
    const obj=await this.client.getObject('TaskManager',manager,['recentTask']);
    if(!obj)throw new ProviderUnavailableError('O ESXi não retornou o TaskManager.');
    const raw=obj.props.recentTask;
    const refs=[...new Set(asArray(get(raw,'ManagedObjectReference')??raw).map(text).filter((id):id is string=>!!id&&isMoRef(id)))].slice(0,200);
    const fields=['info.descriptionId','info.name','info.entityName','info.reason','info.state','info.queueTime','info.startTime','info.completeTime','info.progress','info.error','info.description'];
    const states:Record<string,EsxiServerTask['state']>={queued:'queued',running:'running',success:'succeeded',error:'failed'};
    const date=(v:unknown)=>{const s=text(v);return s&&Number.isFinite(Date.parse(s))?s:null;};
    const safe=(s:string|undefined)=>s?redactString(s).slice(0,1500):null;
    const rows=refs.length?await this.client.retrieve('Task',fields,refs.map(id=>'<objectSet><obj type="Task">'+esc(id)+'</obj></objectSet>').join('')):[];
    const tasks:EsxiServerTask[]=rows.filter(o=>refs.includes(o.id)).map(o=>{
      const p=o.props,error=p['info.error'],state=states[text(p['info.state'])??'']??'unknown';
      const progress=number(p['info.progress']);
      return {id:o.id,descriptionId:safe(text(p['info.descriptionId'])??text(p['info.name']))??'Tarefa ESXi',
        target:safe(text(p['info.entityName'])),user:safe(text(get(p['info.reason'],'userName'))),
        state:state==='failed'&&/RequestCanceled|TaskCanceled/.test(JSON.stringify(error??{}))?'cancelled':state,
        queueTime:date(p['info.queueTime']),startedAt:date(p['info.startTime']),finishedAt:date(p['info.completeTime']),
        progress:progress!==null&&progress<=100?progress:null,message:safe(text(deepFind(error,'localizedMessage'))??text(get(p['info.description'],'message')))};
    });
    return {observedAt:new Date().toISOString(),tasks};
  }
  private async store(id:string):Promise<Store>{
    const moid=this.unprefix(id);await this.direct();
    const o=await this.client.getObject('Datastore',moid,['name','browser','summary.capacity','summary.freeSpace','summary.accessible']);
    const store:Store|null=o&&o.id===moid?{id,moid,browser:text(o.props.browser)??'',name:text(o.props.name)??moid,
      capacity:number(o.props['summary.capacity']),freeSpace:number(o.props['summary.freeSpace']),accessible:text(o.props['summary.accessible'])==='true'}:null;
    if(!store||!store.accessible)throw new ValidationError('Datastore não encontrado ou inacessível.');
    requireMoid(store.browser,'o explorador do datastore');
    return store;
  }
  private qualified(store:Store,path:string){return '['+store.name+']'+(path?' '+path:'');}
  private async task(method:string,type:string,id:string,args:string,signal?:AbortSignal){
    const task=requireMoid(str(await this.client.call(method,type,id,args,signal),'returnval'),'a tarefa de '+method);
    const deadline=Date.now()+120000;
    for(;;){
      signal?.throwIfAborted();
      const result=await this.client.getObject('Task',task,['info.state','info.error','info.result'],signal);
      const p=result?.props;
      if(text(p?.['info.state'])==='success')return p?.['info.result'];
      if(text(p?.['info.state'])==='error')throw new ProviderUnavailableError('O ESXi recusou a tarefa: '+(text(deepFind(p?.['info.error'],'localizedMessage'))??'sem detalhes'));
      if(Date.now()>deadline)throw new TimeoutError('A tarefa ESXi não terminou a tempo. Confira as tarefas no host antes de repetir.');
      if(signal)await wait(this.poll,undefined,{signal});else await delay(this.poll);
    }
  }
  private async entries(store:Store,path:string):Promise<DatastoreEntry[]>{
    // ESXi 6.5 exige também fileOwner na serialização de FileQueryFlags, mesmo quando false.
    const result=await this.task('SearchDatastore_Task','HostDatastoreBrowser',store.browser,
      '<datastorePath>'+esc(this.qualified(store,path))+'</datastorePath><searchSpec><details><fileType>true</fileType><fileSize>true</fileSize><modification>true</modification><fileOwner>false</fileOwner></details><sortFoldersFirst>true</sortFoldersFirst></searchSpec>');
    return asArray(get(result,'file')).flatMap(f=>{
      const raw=str(f,'path');if(!raw)return [];
      const folder=String(get(f,'@_type')??'').endsWith('FolderFileInfo');
      const name=folder?raw.replace(/\/$/,''):raw;
      // A datastore result is relative to the requested directory, no recursive traversal here.
      try{return [{name, path:childPath(path,name),kind:folder?'directory' as const:'file' as const,size:folder?null:number(get(f,'fileSize')),modifiedAt:str(f,'modification')??null}];}
      catch{return [];}
    }).sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory')||a.name.localeCompare(b.name));
  }
  async browse(id:string,path:string){return this.entries(await this.store(id),datastorePath(path));}
  private async makeFolder(store:Store,path:string){
    this.write();const c=await this.direct();
    await this.client.call('MakeDirectory','FileManager',requireMoid(c.fileManager,'o gerenciador de arquivos'),
      '<name>'+esc(this.qualified(store,path))+'</name><createParentDirectories>false</createParentDirectories>');
  }
  async mkdir(id:string,parent:string,name:string){this.write();await this.makeFolder(await this.store(id),childPath(datastorePath(parent),name));return null;}
  private async existingFile(store:Store,path:string){
    datastorePath(path,false);
    const f=(await this.entries(store,parentPath(path))).find(e=>e.path===path&&e.kind==='file');
    if(!f)throw new ValidationError('Arquivo não encontrado no datastore.');
    return f;
  }
  private async writeFile(store:Store,path:string,local:string,size:number,progress:(n:number)=>void,signal?:AbortSignal){
    const stream=createReadStream(local,{highWaterMark:TRANSFER_BUFFER});
    try{await this.client.writeDatastoreFile(store.name,path,stream,size,progress,signal);}finally{stream.destroy();}
  }
  async upload(id:string,parent:string,files:string[],progress:Progress){
    this.write();const store=await this.store(id);datastorePath(parent);
    const existing=new Set((await this.entries(store,parent)).map(x=>x.name));
    const source=await Promise.all(files.map(async local=>({local,name:basename(local),size:(await regularFile(local)).size})));
    const total=source.reduce((n,f)=>n+f.size,0);
    if(!Number.isSafeInteger(total)||store.freeSpace!==null&&total>store.freeSpace)throw new ValidationError('Espaço insuficiente no datastore.');
    for(const f of source){childPath(parent,f.name);if(existing.has(f.name))throw new ValidationError('Já existe um arquivo/pasta com esse nome: '+f.name);existing.add(f.name);}
    let transferred=0;
    for(const f of source){progress({phase:'Enviando',item:f.name,transferred,total});
      await this.writeFile(store,childPath(parent,f.name),f.local,f.size,n=>progress({phase:'Enviando',item:f.name,transferred:transferred+n,total}));transferred+=f.size;}
    return null;
  }
  private async copyToFile(store:Store,path:string,local:string,progress:Progress,phase='Baixando',signal?:AbortSignal){
    const stream=await this.client.readDatastoreFile(store.name,path,signal);
    const len=stream.headers['content-length'];
    const total=len&&/^\d+$/.test(len)?Number(len):null;
    let count=0;
    try{
      if(total!==null){
        const free=await statfs(dirname(local),{bigint:true});
        if(BigInt(total)>free.bavail*free.bsize)throw new ValidationError('Espaço insuficiente no disco local para a transferência.');
      }
      const meter=new Transform({highWaterMark:TRANSFER_BUFFER,transform(chunk:Buffer,_encoding,cb){count+=chunk.length;progress({phase,item:fileName(path),transferred:count,total});cb(null,chunk);}});
      await pipeline(stream,meter,createWriteStream(local,{flags:'wx',mode:0o600,highWaterMark:TRANSFER_BUFFER}),{signal});
      if(total!==null&&count!==total)throw new ValidationError('Download incompleto.');
    }catch(e){signal?.throwIfAborted();throw e;}finally{stream.destroy();}
  }
  async download(id:string,path:string,local:string,progress:Progress){
    const store=await this.store(id);await this.existingFile(store,path);
    // Publish by hard link, so a pre-existing local file is never overwritten.
    const temp=await mkdtemp(join(dirname(local),'.ivm-download-'));
    try{const part=join(temp,'file');await this.copyToFile(store,path,part,progress);
      try{await link(part,local);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new ValidationError('O arquivo local já existe. Escolha outro nome.');throw e;}
      return null;
    }finally{await rm(temp,{recursive:true,force:true});}
  }
  async inspect(source:EsxiPackageSource):Promise<VmPackageInfo>{
    const format=packageFormat(source.path);let networks:string[]=[];
    if(source.kind==='local'){
      await regularFile(source.path);
      if(format==='ovf')networks=ovfInfo(await descriptorFile(source.path));
      if(format==='ova')networks=ovfInfo((await ovaIndex(source.path)).xml);
    }else{
      const store=await this.store(source.datastoreId);await this.existingFile(store,source.path);
      if(format==='ovf')networks=ovfInfo(await readDescriptor(await this.client.readDatastoreFile(store.name,source.path)));
      if(format==='ova')networks=ovfInfo(await remoteOvaDescriptor(await this.client.readDatastoreFile(store.name,source.path)));
    }
    return {name:fileName(source.path.replaceAll('\\','/')),format,networks};
  }
  private async vmTarget(){
    await this.direct();
    const [hosts,dc]=await Promise.all([this.client.listObjects('HostSystem',['parent']),this.client.listObjects('Datacenter',['vmFolder'])]);
    if(hosts.length!==1)throw new ValidationError('Selecione uma conexão direta a um único host ESXi.');
    const host=hosts[0]!;
    const compute=requireMoid(text(host.props.parent),'o recurso de computação');
    const pool=requireMoid(text((await this.client.getObject('ComputeResource',compute,['resourcePool']))?.props.resourcePool),'o pool de recursos');
    if(dc.length!==1)throw new ValidationError('Não foi possível localizar a pasta de máquinas do host.');
    return {host:requireMoid(host.id,'o host'),pool,folder:requireMoid(text(dc[0]?.props.vmFolder),'a pasta de máquinas')};
  }
  private async register(store:Store,path:string,name:string,progress?:Progress,signal?:AbortSignal):Promise<EsxiDeploymentResult>{
    await this.existingFile(store,path);
    const qualified=this.qualified(store,path);
    const vms=await this.client.listObjects('VirtualMachine',['config.files.vmPathName']);
    if(vms.some(v=>text(v.props['config.files.vmPathName'])===qualified))throw new ValidationError('Esta VMX já está registrada no ESXi.');
    const target=await this.vmTarget();
    signal?.throwIfAborted();
    progress?.({phase:'Registrando VM',item:name,transferred:0,total:null,finalizing:true});
    await this.task('RegisterVM_Task','Folder',target.folder,'<path>'+esc(qualified)+'</path><name>'+esc(name)+'</name><asTemplate>false</asTemplate>'+
      '<pool type="ResourcePool">'+esc(target.pool)+'</pool><host type="HostSystem">'+esc(target.host)+'</host>');
    return {message:'Máquina registrada, desligada. Revise os dispositivos e redes antes de ligar.',warnings:[]};
  }
  async deploy(source:EsxiPackageSource,options:EsxiDeploymentOptions,progress:Progress,signal?:AbortSignal):Promise<EsxiDeploymentResult>{
    signal?.throwIfAborted();
    this.write();const name=vmName(options.name),format=packageFormat(source.path);
    progress({phase:'Verificando destino',item:name,transferred:0,total:null});
    if(format==='vmx'){
      if(source.kind==='datastore'){const store=await this.store(source.datastoreId);return this.register(store,datastorePath(source.path,false),name,progress,signal);}
      const store=await this.store(options.datastoreId);
      progress({phase:'Verificando pasta de destino',item:name,transferred:0,total:null});
      // MakeDirectory below is the atomic conflict check for a VMX restore.
      progress({phase:'Analisando backup VMX',item:name,transferred:0,total:null});
      const backup=await inspectVmxFolder(source.path);
      const total=backup.files.reduce((n,f)=>n+f.size,0);
      if(!Number.isSafeInteger(total)||store.freeSpace!==null&&total>store.freeSpace)throw new ValidationError('Espaço insuficiente para enviar a pasta da VM.');
      // MakeDirectory fails if the target exists. Do not upload into an existing backup or running VM.
      signal?.throwIfAborted();
      await this.makeFolder(store,name);
      try {
        for(const dir of backup.directories){signal?.throwIfAborted();await this.makeFolder(store,name+'/'+dir);}
        let sent=0;
        for(const f of backup.files){
          signal?.throwIfAborted();
          progress({phase:'Enviando pasta VMX',item:f.path,transferred:sent,total});
          await this.writeFile(store,name+'/'+f.path,f.local,f.size,n=>progress({phase:'Enviando pasta VMX',item:f.path,transferred:sent+n,total}),signal);sent+=f.size;
        }
        progress({phase:'Registrando VM',item:name,transferred:sent,total});
        return await this.register(store,name+'/'+backup.vmx,name,progress,signal);
      }catch(e){
        if(signal?.aborted&&e===signal.reason)return {cancelled:true,message:'Implantação cancelada.',warnings:['Arquivos já enviados podem permanecer em ['+store.name+'] '+name+'. Confira a pasta antes de repetir.']};
        // Never delete an uploaded backup on error; a registration task may still be running.
        throw new ValidationError('Implantação não concluída. Verifique a pasta ['+store.name+'] '+name+' e as tarefas antes de repetir. '+(e instanceof Error?e.message:''));
      }
    }
    const target=await this.store(options.datastoreId);
    progress({phase:'Verificando pasta de destino',item:name,transferred:0,total:null});
    await this.checkDestination(target,name,signal);
    progress({phase:'Analisando pacote '+format.toUpperCase(),item:name,transferred:0,total:null});
    let stage:string|undefined;
    try{
      let xml:string;let openFile:(path:string)=>Promise<{size:number|null;stream:Readable}>;
      if(format==='ova'){
        let local=source.path;
        if(source.kind==='datastore'){
          const store=await this.store(source.datastoreId);await this.existingFile(store,source.path);
          stage=await mkdtemp(join(tmpdir(),'ivm-ova-'));local=join(stage,'appliance.ova');
          await this.copyToFile(store,source.path,local,progress,'Preparando OVA remoto',signal);
        }
        signal?.throwIfAborted();
        const ova=await ovaIndex(local);xml=ova.xml;openFile=async path=>ova.open(path);
      }else if(source.kind==='local'){
        const root=await realpath(dirname(source.path));xml=await descriptorFile(source.path);
        openFile=async path=>{const file=await localMember(root,path);return {size:file.size,stream:createReadStream(file.path,{highWaterMark:TRANSFER_BUFFER})};};
      }else{
        const store=await this.store(source.datastoreId);await this.existingFile(store,source.path);
        xml=await readDescriptor(await this.client.readDatastoreFile(store.name,source.path));
        const parent=parentPath(source.path);
        openFile=async path=>{
          const rel=packageMember(path),full=parent?parent+'/'+rel:rel;
          const entry=await this.existingFile(store,full);const stream=await this.client.readDatastoreFile(store.name,full,signal);
          const len=stream.headers['content-length'];return {size:len&&/^\d+$/.test(len)?Number(len):entry.size,stream};
        };
      }
      return await this.importOvf(target,xml,openFile,options,progress,signal);
    }finally{if(stage)await rm(stage,{recursive:true,force:true});}
  }
  private async checkDestination(store:Store,name:string,signal?:AbortSignal){
    signal?.throwIfAborted();
    const conflict=()=>{throw new ValidationError('Já existe uma pasta ou arquivo no destino ['+store.name+'] '+name+'. Nenhum arquivo foi alterado. Escolha outro nome (por exemplo '+name.slice(0,76)+'-2).');};
    const quick=AbortSignal.timeout(5000);
    const probeSignal=signal?AbortSignal.any([signal,quick]):quick;
    // GET the exact path and its directory form. Both must return 404 before
    // treating it as absent; permission/redirect/timeout are not evidence.
    const codes=await Promise.all([name,name+'/'].map(path=>this.client.probeDatastorePath(store.name,path,probeSignal).catch(()=>0)));
    signal?.throwIfAborted();
    if(codes.some(code=>code>=200&&code<300))conflict();
    if(codes.every(code=>code===404))return;
    // Compatibility fallback, matching only the requested name; no VMDK
    // metadata or full-root scan. Never fail open if the server is slow.
    const deadline=AbortSignal.timeout(8000);
    const searchSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    let result:unknown;
    try{
      result=await this.task('SearchDatastore_Task','HostDatastoreBrowser',store.browser,
        '<datastorePath>'+esc(this.qualified(store,''))+'</datastorePath><searchSpec><details><fileType>false</fileType><fileSize>false</fileSize><modification>false</modification><fileOwner>false</fileOwner></details><searchCaseInsensitive>true</searchCaseInsensitive><matchPattern>'+esc(name)+'</matchPattern></searchSpec>',searchSignal);
    }catch(e){
      signal?.throwIfAborted();
      if(deadline.aborted||e instanceof TimeoutError)throw new TimeoutError('O ESXi não confirmou se a pasta de destino está livre. A importação não foi iniciada; verifique o datastore e tente novamente.');
      throw e;
    }
    signal?.throwIfAborted();
    if(!result||text(get(result,'folderPath'))===undefined)throw new ProviderUnavailableError('O ESXi não retornou um resultado válido para a verificação do destino.');
    if(asArray(get(result,'file')).some(f=>str(f,'path')?.replace(/\/$/,'').toLowerCase()===name.toLowerCase()))conflict();

  }
  private async importOvf(store:Store,xml:string,openFile:(path:string)=>Promise<{size:number|null;stream:Readable}>,options:EsxiDeploymentOptions,progress:Progress,signal?:AbortSignal):Promise<EsxiDeploymentResult>{
    signal?.throwIfAborted();
    const adjusted=options.ignoreIso?withoutIsoMedia(xml):{xml,removed:0};
    const networks=ovfInfo(adjusted.xml);const mappings=options.networks;
    if(mappings.length!==networks.length||networks.some(n=>mappings.filter(m=>m.source===n).length!==1))
      throw new ValidationError('Mapeie todas as redes declaradas no OVF.');
    progress({phase:'Validando redes e recursos',item:options.name,transferred:0,total:null});
    const [available,target,c]=await Promise.all([mappings.length?this.client.listObjects('Network',['name']):Promise.resolve([]),this.vmTarget(),this.direct()]);
    signal?.throwIfAborted();
    const networkXml=mappings.map(m=>{
      const id=this.unprefix(m.networkId),net=available.find(n=>n.id===id);
      if(!net)throw new ValidationError('A rede escolhida não está disponível no host.');
      return '<networkMapping><name>'+esc(m.source)+'</name><network type="Network">'+esc(id)+'</network></networkMapping>';
    }).join('');
    progress({phase:'Validando especificação OVF no ESXi',item:options.name,transferred:0,total:null});
    const result=await this.client.callFull('CreateImportSpec','OvfManager',requireMoid(c.ovfManager,'o gerenciador OVF'),
      '<ovfDescriptor>'+esc(adjusted.xml)+'</ovfDescriptor><resourcePool type="ResourcePool">'+esc(target.pool)+'</resourcePool><datastore type="Datastore">'+esc(store.moid)+'</datastore>'+
      '<cisp><locale></locale><deploymentOption></deploymentOption><entityName>'+esc(vmName(options.name))+'</entityName><hostSystem type="HostSystem">'+esc(target.host)+'</hostSystem>'+networkXml+'<diskProvisioning>'+options.provisioning+'</diskProvisioning></cisp>');
    const rv=get(result.result,'returnval');
    const errors=asArray(get(rv,'error'));if(errors.length)throw new ValidationError('ESXi recusou o OVF: '+errors.map(e=>str(e,'localizedMessage')??'erro de compatibilidade').join('; '));
    const warnings=asArray(get(rv,'warning')).map(w=>str(w,'localizedMessage')??'Aviso de compatibilidade OVF.');
    if(adjusted.removed)warnings.push('Foram ignoradas '+adjusted.removed+' unidade(s) CD/DVD com mídia ISO; o arquivo de origem e os discos virtuais foram preservados.');
    // Preserve the typed import specification exactly as generated by the trusted ESXi; the generic XML parser loses namespaces.
    const spec=result.text.match(/<importSpec\b([^>]*)>([\s\S]*?)<\/importSpec>/);
    if(!spec||!get(rv,'importSpec'))throw new ProviderUnavailableError('O ESXi não gerou uma especificação de importação.');
    const items=asArray(get(rv,'fileItem')).map(item=>({path:str(item,'path')??'',deviceId:str(item,'deviceId')??'',size:number(get(item,'size')),create:str(item,'create')==='true'}));
    for(const item of items){packageMember(item.path);if(!item.deviceId)throw new ValidationError('O OVF possui item de importação inválido.');}
    // Check files and sizes before creating the VM/lease. A missing VMDK must
    // not leave behind a partially deployed machine on the target host.
    progress({phase:'Validando discos virtuais',item:options.name,transferred:0,total:null});
    for(const item of items){
      signal?.throwIfAborted();
      let source:{size:number|null;stream:Readable}|undefined;
      try{source=await openFile(item.path);}
      catch{signal?.throwIfAborted();throw new ValidationError('Arquivo necessário ao OVF/OVA não encontrado ou inacessível: '+item.path);}
      finally{source?.stream.destroy();}
      const size=source.size??item.size;
      if(size===null||!Number.isSafeInteger(size)||size<=0||(item.size!==null&&item.size>0&&item.size!==size))
        throw new ValidationError('Tamanho do arquivo OVF não corresponde ao descritor: '+item.path);
    }
    signal?.throwIfAborted();
    progress({phase:'Solicitando sessão NFC ao ESXi',item:options.name,transferred:0,total:null});
    const lease=requireMoid(str(await this.client.call('ImportVApp','ResourcePool',target.pool,
      '<spec'+spec[1]+(spec[1]?.includes('xmlns:vim25=')?'':' xmlns:vim25="urn:vim25"')+'>'+spec[2]+'</spec><folder type="Folder">'+esc(target.folder)+'</folder><host type="HostSystem">'+esc(target.host)+'</host>'),'returnval'),'a sessão NFC',isNfcLeaseRef);
    let heartbeat:ReturnType<typeof setInterval>|undefined,beat:Promise<unknown>|undefined,leaseError:unknown,percent=0,activeStream:Readable|undefined,complete=false;
    try{
      progress({phase:'Aguardando o ESXi preparar a VM e os discos (NFC)',item:options.name,transferred:0,total:null});
      const deadline=Date.now()+120000;let info:unknown;
      for(;;){
        signal?.throwIfAborted();
        const obj=await this.client.getObject('HttpNfcLease',lease,['state','info','error']);
        const state=text(obj?.props.state);
        if(state==='ready'){info=obj?.props.info;break;}
        if(state==='error'||state==='done'){
          const fault=obj?.props.error;
          const detail=text(deepFind(fault,'localizedMessage'))??state;
          const file=text(deepFind(fault,'file'));
          const missing=/FileNotFound/i.test(detail)||JSON.stringify(fault??{}).includes('FileNotFound');
          throw new ProviderUnavailableError('ESXi não iniciou a importação: '+detail+(file?' · Arquivo: '+file:'')+
            (missing?' · Verifique o datastore de destino, mídias ISO vinculadas e tarefas anteriores. '+(options.ignoreIso?'A opção de ignorar ISO foi aplicada.':'Tente importar com a opção de ignorar mídias ISO.')+' Se persistir, consulte /var/log/hostd.log no ESXi.':''));
        }
        if(Date.now()>deadline)throw new TimeoutError('O ESXi não disponibilizou a sessão NFC em 120 segundos. Confira as tarefas, o espaço e o desempenho do datastore e /var/log/hostd.log.');
        await delay(this.poll);
      }
      signal?.throwIfAborted();
      const devices=asArray(get(info,'deviceUrl'));
      await this.client.call('HttpNfcLeaseProgress','HttpNfcLease',lease,'<percent>0</percent>');
      heartbeat=setInterval(()=>{
        if(beat||leaseError)return;
        beat=this.client.call('HttpNfcLeaseProgress','HttpNfcLease',lease,'<percent>'+percent+'</percent>')
          .catch(e=>{leaseError=e;activeStream?.destroy(new Error('A sessão NFC expirou.'));}).finally(()=>{beat=undefined;});
      },Math.min(10000,Math.max(1000,(number(get(info,'leaseTimeout'))??60)*250)));
      const total=items.every(i=>i.size!==null)?items.reduce((n,i)=>n+(i.size??0),0):null;
      let sent=0;
      for(const item of items){
        signal?.throwIfAborted();
        if(leaseError)throw leaseError;
        const matched=devices.filter(d=>str(d,'importKey')===item.deviceId);
        if(matched.length!==1||!str(matched[0],'url'))throw new ProviderUnavailableError('O ESXi não retornou a URL NFC de um disco.');
        progress({phase:'Importando OVF/OVA',item:item.path,transferred:sent,total});
        const source=await openFile(item.path);activeStream=source.stream;
        try{
          const size=source.size??item.size;
          if(size===null||!Number.isSafeInteger(size)||size<=0||(item.size!==null&&item.size>0&&item.size!==size))
            throw new ValidationError('Tamanho do arquivo OVF não corresponde ao descritor: '+item.path);
          await this.client.uploadLeaseFile(str(matched[0],'url')!,source.stream,size,item.create,n=>{
            if(total&&total>0)percent=Math.min(99,Math.floor((sent+n)*100/total));
            progress({phase:'Importando OVF/OVA',item:item.path,transferred:sent+n,total});
          },signal);sent+=size;
        }finally{activeStream.destroy();activeStream=undefined;}
      }
      if(heartbeat)clearInterval(heartbeat);await beat;if(leaseError)throw leaseError;
      signal?.throwIfAborted();
      progress({phase:'Finalizando importação',item:options.name,transferred:sent,total,finalizing:true});
      await this.client.call('HttpNfcLeaseProgress','HttpNfcLease',lease,'<percent>100</percent>');
      await this.client.call('HttpNfcLeaseComplete','HttpNfcLease',lease);complete=true;
      return {message:'Máquina importada, desligada. Revise a configuração antes de ligar.',warnings};
    }catch(error){
      if(heartbeat)clearInterval(heartbeat);await beat;
      if(!complete){
        try{await this.client.call('HttpNfcLeaseAbort','HttpNfcLease',lease);}
        catch{if(signal?.aborted)throw new ValidationError('Envio interrompido, mas o ESXi não confirmou o cancelamento da sessão NFC. Confira as tarefas e arquivos no servidor antes de repetir.');}
      }
      throw error;
    }finally{
      if(heartbeat)clearInterval(heartbeat);await beat;
    }
  }
}
