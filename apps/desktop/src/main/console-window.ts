import { BrowserWindow, dialog, shell } from 'electron';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { PermissionError, ValidationError } from '@ivm/core';
import type { IvmService } from '@ivm/service';
import { IPC_CHANNELS, IPC_EVENTS, IPC_SEND, type ConnectionDTO, type ConsoleWindowContext, type ConsoleWorkspaceContext, type VmRef } from '@ivm/shared';
import type { ConsoleHub, SenderLike } from './console-hub';
import { applicationIcon, windowLayout } from './window-layout';
import { buildWebPreferences } from './window-options';

interface Owned { win: BrowserWindow; tabs: Map<string,ConsoleWindowContext>; activeId: string; revision: number; owner: Pick<SenderLike,'send'|'isDestroyed'> }
const keyOf=(ref:VmRef)=>JSON.stringify([ref.connectionId,ref.vmId]);
function parseRef(input:unknown):VmRef {
  const p=input as Partial<VmRef>|null;
  if(!p||typeof p.connectionId!=='string'||typeof p.vmId!=='string'||p.vmId.length>256||!p.vmId.startsWith(p.connectionId+':'))
    throw new ValidationError('Identificador de VM inválido.');
  return {connectionId:p.connectionId,vmId:p.vmId};
}

/** URI documentada do cliente nativo. Não inclui usuário, senha ou ticket de sessão.
 * Aceita somente destino do cadastro local e um MOID validado, nunca URI do renderer.
 */
function vmrcUri(conn:ConnectionDTO,ref:VmRef):string {
  const moid=ref.vmId.slice(ref.connectionId.length+1);
  if(!/^[A-Za-z0-9._-]{1,64}$/.test(moid))throw new ValidationError('Identificador de VM inválido.');
  const host=conn.host;
  if(typeof host!=='string'||!Number.isInteger(conn.port)||conn.port<1||conn.port>65535)throw new ValidationError('Endereço ESXi inválido.');
  const plain=host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host;
  const ip6=isIP(plain)===6&&!plain.includes('%');
  if(!ip6&&(!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host)||host.includes('..')))throw new ValidationError('Endereço ESXi inválido.');
  return `vmrc://${ip6?'['+plain+']':host}:${conn.port}/?moid=${encodeURIComponent(moid)}`;
}

/** Janelas do console: cada renderer só pode acessar as VMs autorizadas nas próprias abas. */
export class ConsoleWindows {
  private readonly windows=new Set<Owned>();
  private group:Owned|undefined;
  constructor(private readonly service:Pick<IvmService,'listConnections'|'getVmDetails'>,
    private readonly hub:Pick<ConsoleHub,'closeOwner'|'closeVm'>,private readonly main:BrowserWindow,
    private readonly dataDir:string,private readonly devUrl?:string){}
  private owner(sender:unknown){return [...this.windows].find(w=>w.owner===sender&&!w.win.isDestroyed());}
  private containing(key:string){return [...this.windows].find(w=>!w.win.isDestroyed()&&w.tabs.has(key));}
  isOwner(sender:unknown){return !!this.owner(sender);}
  private state(w:Owned):ConsoleWorkspaceContext {
    return {tabs:[...w.tabs.values()],activeId:w.activeId,revision:w.revision,detached:w!==this.group};
  }
  context(sender:SenderLike){
    const w=this.owner(sender);if(!w)throw new ValidationError('Janela do console não autorizada.');
    return this.state(w);
  }
  private publish(w:Owned){
    w.revision++;
    if(!w.win.isDestroyed())w.owner.send(IPC_EVENTS.consoleWindowChanged,this.state(w));
  }
  private ownsRef(w:Owned,input:unknown){
    try{return w.tabs.has(keyOf(parseRef(input)));}catch{return false;}
  }
  allows(sender:unknown,channel:string,input:unknown){
    const w=this.owner(sender);if(!w)return false;
    if(channel===IPC_CHANNELS.consoleVmrcOpen){
      try{return w.activeId===keyOf(parseRef(input))&&w.tabs.get(w.activeId)?.vmrcAllowed===true;}catch{return false;}
    }
    if(channel===IPC_CHANNELS.consoleWindowContext||channel===IPC_CHANNELS.clipboardRead||channel===IPC_CHANNELS.clipboardWrite||channel===IPC_CHANNELS.consoleFullscreen)return true;
    return (channel===IPC_CHANNELS.consoleOpen||channel===IPC_CHANNELS.consoleWindowSelect||channel===IPC_CHANNELS.consoleWindowClose||channel===IPC_CHANNELS.consoleWindowDetach) && this.ownsRef(w,input);
  }
  allowsSend(sender:unknown,channel:string){return this.isOwner(sender)&&(channel===IPC_SEND.consoleSend||channel===IPC_SEND.consoleClose);}
  private focus(win:BrowserWindow){if(win.isMinimized())win.restore();win.show();win.focus();}
  private activate(w:Owned,ref:VmRef){w.activeId=keyOf(ref);this.publish(w);}
  private lookup(sender:SenderLike,input:unknown){
    const w=this.owner(sender);const ref=parseRef(input);const key=keyOf(ref);
    const tab=w?.tabs.get(key);if(!w||!tab)throw new ValidationError('Aba do console não autorizada.');
    return {w,tab,key};
  }
  select(sender:SenderLike,input:unknown):null{
    const {w,tab}=this.lookup(sender,input);this.activate(w,tab);return null;
  }
  private remove(w:Owned,key:string){
    const tab=w.tabs.get(key);if(!tab)return;
    const keys=[...w.tabs.keys()],index=keys.indexOf(key);
    w.tabs.delete(key);this.hub.closeVm(w.owner,tab);
    if(w.activeId===key)w.activeId=keys[index+1]??keys[index-1]??'';
    if(!w.tabs.size){w.win.destroy();return;}
    this.publish(w);
  }
  closeTab(sender:SenderLike,input:unknown):null{
    const {w,key}=this.lookup(sender,input);this.remove(w,key);return null;
  }
  detach(sender:SenderLike,input:unknown):null{
    const {w,tab,key}=this.lookup(sender,input);
    if(w.tabs.size===1 && w!==this.group){this.focus(w.win);return null;}
    // A nova janela recebe autorização exclusiva para esta VM; a antiga encerra apenas seu console.
    this.create(tab,false);
    this.remove(w,key);return null;
  }
  fullscreen(sender:SenderLike,input:unknown):null {
    if(typeof input!=='boolean')throw new ValidationError('Estado de tela cheia inválido.');
    const win=sender===this.main.webContents?this.main:this.owner(sender)?.win;
    if(!win||win.isDestroyed())throw new ValidationError('Janela do console não autorizada.');
    win.setFullScreen(input);return null;
  }
  /** Abre o VMRC instalado no sistema, sem transferir credenciais ou reduzir o isolamento do IVM. */
  async openVmrc(sender:SenderLike,input:unknown):Promise<null>{
    const ref=parseRef(input);
    const authorized=()=>!this.main.isDestroyed()&&(sender===this.main.webContents||this.allows(sender,IPC_CHANNELS.consoleVmrcOpen,ref));
    if(!authorized())throw new PermissionError('Origem ou aba do console não autorizada.');
    const connection=()=>{
      const c=this.service.listConnections().find(c=>c.id===ref.connectionId&&c.enabled&&c.platform==='esxi'&&c.tlsStatus==='trusted');
      if(!c)throw new ValidationError('Servidor ESXi inválido ou não confiável.');
      if(c.readOnly!==false)throw new PermissionError('O VMware Remote Console não está disponível para conexões em modo somente leitura do IVM.');
      return c;
    };
    const initial=vmrcUri(connection(),ref);
    // A consulta existente valida a VM real e o certificado fixado no IVM.
    const vm=await this.service.getVmDetails(ref);
    if(vm.powerState!=='on')throw new ValidationError('Ligue a máquina virtual para abrir o console.');
    if(!authorized())throw new PermissionError('A aba do console não está mais ativa.');
    if(vmrcUri(connection(),ref)!==initial)throw new ValidationError('O endereço do servidor mudou. Tente novamente.');
    try{await shell.openExternal(initial);}
    catch{throw new ValidationError('Não foi possível abrir o VMware Remote Console. Instale o VMRC e confira a associação do protocolo vmrc:// no Windows.');}
    return null;
  }

  async open(sender:SenderLike,input:unknown):Promise<null>{
    if(this.main.isDestroyed()||sender!==this.main.webContents)throw new ValidationError('Origem não autorizada.');
    const ref=parseRef(input),key=keyOf(ref);
    const connection=this.service.listConnections().find(c=>c.id===ref.connectionId&&c.enabled&&c.platform==='esxi'&&c.tlsStatus==='trusted');
    if(!connection)throw new ValidationError('Servidor ESXi inválido ou não confiável.');
    const existing=this.containing(key);if(existing){this.activate(existing,ref);this.focus(existing.win);return null;}
    const vm=await this.service.getVmDetails(ref);
    if(this.main.isDestroyed())throw new ValidationError('O aplicativo está encerrando.');
    if(vm.powerState!=='on')throw new ValidationError('Ligue a máquina virtual para abrir o console.');
    const concurrent=this.containing(key);if(concurrent){this.activate(concurrent,ref);this.focus(concurrent.win);return null;}
    const tab:ConsoleWindowContext={...ref,vmName:vm.name,powered:true,clipboardEnabled:vm.clipboardEnabled,vmrcAllowed:connection.readOnly===false};
    if(this.group&&!this.group.win.isDestroyed()){
      this.group.tabs.set(key,tab);this.activate(this.group,ref);this.focus(this.group.win);
    }else this.create(tab,true);
    return null;
  }
  private create(tab:ConsoleWindowContext,group:boolean):Owned{
    const key=keyOf(tab);
    const {restored,track}=windowLayout(this.dataDir,false,false,group?'console:workspace':'console:'+key);
    const icon=applicationIcon();
    const win=new BrowserWindow({
      x:restored.x,y:restored.y,width:restored.width,height:restored.height,minWidth:Math.min(640,restored.width),minHeight:Math.min(400,restored.height),
      title:(group?'Consoles ESXi':tab.vmName+' — Console')+' · Ideal Virtual Manager',show:false,backgroundColor:'#171d26',autoHideMenuBar:true,
      ...(icon?{icon}:{}),webPreferences:{...buildWebPreferences(join(__dirname,'../preload/index.js')),additionalArguments:['--ivm-console']},
    });
    const owned:Owned={win,owner:win.webContents,tabs:new Map([[key,tab]]),activeId:key,revision:0};
    this.windows.add(owned);if(group)this.group=owned;
    track(win);win.removeMenu();
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.on('page-title-updated',e=>e.preventDefault());
    win.once('closed',()=>{this.windows.delete(owned);if(this.group===owned)this.group=undefined;this.hub.closeOwner(owned.owner);});
    if(restored.isMaximized)win.maximize();
    win.once('ready-to-show',()=>this.focus(win));
    const loading=this.devUrl?win.loadURL(new URL('console-window.html',this.devUrl).href):win.loadFile(join(__dirname,'../renderer/console-window.html'));
    void loading.catch(()=>{if(!win.isDestroyed()){dialog.showErrorBox('Console ESXi','Não foi possível abrir o console.');win.destroy();}});
    return owned;
  }
  destroy(){for(const {win} of [...this.windows])if(!win.isDestroyed())win.destroy();}
}
