import { BrowserWindow, dialog } from 'electron';
import { join } from 'node:path';
import { ValidationError } from '@ivm/core';
import type { IvmService } from '@ivm/service';
import { IPC_CHANNELS, IPC_EVENTS, type EsxiDatastoreWindowContext } from '@ivm/shared';
import type { SenderLike } from './console-hub';
import { applicationIcon, windowLayout } from './window-layout';
import { buildWebPreferences } from './window-options';

interface OwnedWindow { win: BrowserWindow; context: EsxiDatastoreWindowContext; active: number }
const fileActions=new Set(['browse','mkdir','upload','download','inspectRemote']);
const guardedActions=new Set(['mkdir','upload','download','inspectRemote','selectLocal','selectRecent','deploy']);
const hostActions=new Set(['stores','networks','deploy','cancelDeploy']);

/** One native window per connection/datastore. Renderer access is bound to that pair. */
export class EsxiDatastoreWindows {
  private readonly windows=new Map<string,OwnedWindow>();
  private mainActive=0;
  constructor(private readonly service:Pick<IvmService,'listConnections'|'esxiDatastore'>,private readonly main:BrowserWindow,
    private readonly dataDir:string,private readonly devUrl?:string){}

  private owner(sender:unknown){return [...this.windows.values()].find(w=>!w.win.isDestroyed()&&w.win.webContents===sender);}
  isOwner(sender:unknown){return !!this.owner(sender);}
  context(sender:SenderLike):EsxiDatastoreWindowContext {
    const owned=this.owner(sender);
    if(!owned)throw new ValidationError('Janela de datastore não autorizada.');
    return owned.context;
  }
  allows(sender:unknown,channel:string,payload:unknown):boolean {
    const owned=this.owner(sender);
    if(!owned)return false;
    if(channel===IPC_CHANNELS.esxiDatastoreWindowContext)return true;
    if(channel!==IPC_CHANNELS.esxiDatastore)return false;
    const req=payload as {connectionId?:unknown;datastoreId?:unknown;action?:unknown;options?:{datastoreId?:unknown}}|null;
    if(!req||req.connectionId!==owned.context.connection.id||typeof req.action!=='string')return false;
    if(fileActions.has(req.action))return req.datastoreId===owned.context.datastore.id;
    if(!hostActions.has(req.action))return false;
    // Deployment can choose another destination *on the same host*; backend verifies it exists.
    if(req.action==='deploy')return typeof req.options?.datastoreId==='string'&&req.options.datastoreId.startsWith(owned.context.connection.id+':');
    return true;
  }
  async run<T>(sender:SenderLike,payload:unknown,operation:()=>Promise<T>):Promise<T>{
    const owned=this.owner(sender);
    const action=(payload as {action?:string}|null)?.action;
    if(!owned){
      // Local imports belong to the main renderer. Keep the application open until
      // the native selection or deployment completes (including the NFC upload).
      if(sender!==this.main.webContents||!guardedActions.has(action??''))return operation();
      this.mainActive++;
      try{return await operation();}finally{this.mainActive--;}
    }
    if(!this.allows(sender,IPC_CHANNELS.esxiDatastore,payload))throw new ValidationError('Operação fora do datastore desta janela.');
    const guarded=guardedActions.has(action??'');
    if(guarded)owned.active++;
    try{
      const result=await operation();
      if(action==='deploy'&&!this.main.isDestroyed())this.main.webContents.send(IPC_EVENTS.esxiInventoryChanged);
      return result;
    }finally{if(guarded)owned.active--;}
  }
  private focus(win:BrowserWindow){
    if(win.isMinimized())win.restore();
    if(!win.isVisible())win.show();
    win.focus();
  }
  private warnBusy(win:BrowserWindow){
    this.focus(win);
    void dialog.showMessageBox(win,{type:'info',title:'Datastore ESXi',message:'Aguarde a conclusão da operação antes de fechar esta janela.'});
  }
  async open(sender:SenderLike,value:unknown):Promise<null>{
    if(this.main.isDestroyed()||sender!==this.main.webContents)throw new ValidationError('Origem não autorizada.');
    const p=value as {connectionId?:unknown;datastoreId?:unknown}|null;
    if(!p||typeof p.connectionId!=='string'||typeof p.datastoreId!=='string'||p.datastoreId.length>256||
      !p.datastoreId.startsWith(p.connectionId+':'))throw new ValidationError('Datastore inválido.');
    const connection=this.service.listConnections().find(c=>c.id===p.connectionId&&c.enabled&&c.platform==='esxi'&&c.tlsStatus==='trusted');
    if(!connection)throw new ValidationError('Servidor ESXi inválido ou não confiável.');
    const key=JSON.stringify([connection.id,p.datastoreId]);
    const old=this.windows.get(key);
    if(old&&!old.win.isDestroyed()){this.focus(old.win);return null;}
    const stores=await this.service.esxiDatastore(connection.id,'stores',false,false,provider=>provider.datastores.listStores());
    const datastore=stores.find(s=>s.id===p.datastoreId&&s.accessible);
    if(!datastore)throw new ValidationError('Datastore não encontrado ou inacessível.');
    if(this.main.isDestroyed())throw new ValidationError('O aplicativo está encerrando.');
    // Concurrent clicks can resolve together: recheck after the network request.
    const existing=this.windows.get(key);
    if(existing&&!existing.win.isDestroyed()){this.focus(existing.win);return null;}
    const {restored,track}=windowLayout(this.dataDir,false,false,key);
    const icon=applicationIcon();
    const win=new BrowserWindow({
      ...(icon?{icon}:{}),x:restored.x,y:restored.y,width:restored.width,height:restored.height,
      minWidth:Math.min(760,restored.width),minHeight:Math.min(480,restored.height),
      title:datastore.name+' · '+connection.name+' — Ideal Virtual Manager',
      backgroundColor:'#171d26',show:false,autoHideMenuBar:true,
      webPreferences:{...buildWebPreferences(join(__dirname,'../preload/index.js')),additionalArguments:['--ivm-esxi-datastore']},
    });
    const owned:OwnedWindow={win,context:{connection,datastore,stores},active:0};
    this.windows.set(key,owned);
    track(win);win.removeMenu();
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.on('close',e=>{if(owned.active){e.preventDefault();this.warnBusy(win);}});
    win.once('closed',()=>{if(this.windows.get(key)===owned)this.windows.delete(key);});
    if(restored.isMaximized)win.maximize();
    win.show();win.focus();
    const loading=this.devUrl?win.loadURL(new URL('esxi-datastore.html',this.devUrl).href):win.loadFile(join(__dirname,'../renderer/esxi-datastore.html'));
    void loading.catch(()=>{if(!win.isDestroyed()){dialog.showErrorBox('Datastore ESXi','Não foi possível abrir o explorador.');win.destroy();}});
    return null;
  }
  closeBeforeExit(){
    if(this.mainActive&&!this.main.isDestroyed()){this.warnBusy(this.main);return false;}
    const active=[...this.windows.values()].find(w=>w.active&&!w.win.isDestroyed());
    if(active){this.warnBusy(active.win);return false;}
    for(const {win} of [...this.windows.values()])if(!win.isDestroyed())win.close();
    return true;
  }
  destroy(){for(const {win} of [...this.windows.values()])if(!win.isDestroyed())win.destroy();}
}
