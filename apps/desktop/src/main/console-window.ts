import { BrowserWindow, dialog } from 'electron';
import { join } from 'node:path';
import { ValidationError } from '@ivm/core';
import type { IvmService } from '@ivm/service';
import { IPC_CHANNELS, IPC_SEND, type ConsoleWindowContext } from '@ivm/shared';
import type { ConsoleHub, SenderLike } from './console-hub';
import { applicationIcon, windowLayout } from './window-layout';
import { buildWebPreferences } from './window-options';

interface Owned { win: BrowserWindow; context: ConsoleWindowContext; owner: Pick<SenderLike,'send'|'isDestroyed'> }

/** Console windows are tied to a single VM, not a second administrative renderer. */
export class ConsoleWindows {
  private readonly windows=new Map<string,Owned>();
  constructor(private readonly service:Pick<IvmService,'listConnections'|'getVmDetails'>,
    private readonly hub:Pick<ConsoleHub,'closeOwner'>,private readonly main:BrowserWindow,
    private readonly dataDir:string,private readonly devUrl?:string){}
  private owner(sender:unknown){return [...this.windows.values()].find(w=>w.owner===sender&&!w.win.isDestroyed());}
  isOwner(sender:unknown){return !!this.owner(sender);}
  context(sender:SenderLike){
    const w=this.owner(sender);if(!w)throw new ValidationError('Janela do console não autorizada.');
    return w.context;
  }
  allows(sender:unknown,channel:string,input:unknown){
    const w=this.owner(sender);if(!w)return false;
    if(channel===IPC_CHANNELS.consoleWindowContext||channel===IPC_CHANNELS.clipboardRead||channel===IPC_CHANNELS.clipboardWrite)return true;
    const p=input as Partial<ConsoleWindowContext>|null;
    return channel===IPC_CHANNELS.consoleOpen && !!p && p.connectionId===w.context.connectionId&&p.vmId===w.context.vmId;
  }
  allowsSend(sender:unknown,channel:string){return this.isOwner(sender)&&(channel===IPC_SEND.consoleSend||channel===IPC_SEND.consoleClose);}
  private focus(win:BrowserWindow){if(win.isMinimized())win.restore();win.show();win.focus();}
  async open(sender:SenderLike,input:unknown):Promise<null>{
    if(this.main.isDestroyed()||sender!==this.main.webContents)throw new ValidationError('Origem não autorizada.');
    const p=input as Partial<ConsoleWindowContext>|null;
    if(!p||typeof p.connectionId!=='string'||typeof p.vmId!=='string'||p.vmId.length>256||!p.vmId.startsWith(p.connectionId+':'))
      throw new ValidationError('Identificador de VM inválido.');
    const connection=this.service.listConnections().find(c=>c.id===p.connectionId&&c.enabled&&c.platform==='esxi'&&c.tlsStatus==='trusted');
    if(!connection)throw new ValidationError('Servidor ESXi inválido ou não confiável.');
    const ref={connectionId:p.connectionId,vmId:p.vmId};
    const key=JSON.stringify([ref.connectionId,ref.vmId]);
    const existing=this.windows.get(key);if(existing&&!existing.win.isDestroyed()){this.focus(existing.win);return null;}
    const vm=await this.service.getVmDetails(ref);
    if(this.main.isDestroyed())throw new ValidationError('O aplicativo está encerrando.');
    if(vm.powerState!=='on')throw new ValidationError('Ligue a máquina virtual para abrir o console.');
    const concurrent=this.windows.get(key);if(concurrent&&!concurrent.win.isDestroyed()){this.focus(concurrent.win);return null;}
    const {restored,track}=windowLayout(this.dataDir,false,false,'console:'+key);
    const icon=applicationIcon();
    const win=new BrowserWindow({
      x:restored.x,y:restored.y,width:restored.width,height:restored.height,minWidth:Math.min(640,restored.width),minHeight:Math.min(400,restored.height),
      title:vm.name+' — Console · Ideal Virtual Manager',show:false,backgroundColor:'#171d26',autoHideMenuBar:true,
      ...(icon?{icon}:{}),webPreferences:{...buildWebPreferences(join(__dirname,'../preload/index.js')),additionalArguments:['--ivm-console']},
    });
    const owned:Owned={win,owner:win.webContents,context:{...ref,vmName:vm.name,powered:true,clipboardEnabled:vm.clipboardEnabled}};
    this.windows.set(key,owned);
    track(win);win.removeMenu();
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.on('page-title-updated',e=>e.preventDefault());
    win.once('closed',()=>{this.hub.closeOwner(owned.owner);if(this.windows.get(key)===owned)this.windows.delete(key);});
    if(restored.isMaximized)win.maximize();
    win.once('ready-to-show',()=>this.focus(win));
    const loading=this.devUrl?win.loadURL(new URL('console-window.html',this.devUrl).href):win.loadFile(join(__dirname,'../renderer/console-window.html'));
    void loading.catch(()=>{if(!win.isDestroyed()){dialog.showErrorBox('Console ESXi','Não foi possível abrir o console.');win.destroy();}});
    return null;
  }
  destroy(){for(const {win} of [...this.windows.values()])if(!win.isDestroyed())win.destroy();}
}
