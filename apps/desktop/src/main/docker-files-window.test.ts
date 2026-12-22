import { describe, expect, it, vi } from 'vitest';
import { DOCKER_FILES_IPC, IPC_CHANNELS, type SshProfileDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

const handlers = vi.hoisted(()=>new Map<string,(event:unknown)=>void>());
const windows = vi.hoisted(()=>[] as Array<{
  webContents: SenderLike & {mainFrame:object}; emit(name:string):boolean; destroy():void; options:unknown; calls:string[]; isVisible():boolean;
}>);
vi.mock('electron', async()=>{
  const {EventEmitter}=await import('node:events');
  class FakeWindow extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{send:vi.fn(),setWindowOpenHandler:vi.fn(),mainFrame:{}});
    dead=false;
    visible=false;
    calls:string[]=[];
    constructor(public options:unknown){super();windows.push(this);}
    isDestroyed(){return this.dead;}
    removeMenu(){}
    isVisible(){return this.visible;}
    show(){this.visible=true;this.calls.push('show');}
    isMinimized(){return false;}
    focus(){this.calls.push('focus');}
    loadFile(path:string){this.calls.push('load:'+path);return new Promise<void>(()=>undefined);}
    destroy(){this.dead=true;this.emit('closed');}
  }
  return {BrowserWindow:FakeWindow,ipcMain:{on:(channel:string,cb:(event:unknown)=>void)=>handlers.set(channel,cb)},dialog:{showMessageBox:vi.fn(),showErrorBox:vi.fn()}};
});
vi.mock('./window-layout',()=>({applicationIcon:()=>undefined,windowLayout:()=>({restored:{x:0,y:0,width:1000,height:600},track:()=>undefined})}));
import { DockerFilesWindow, parseDockerFilesTarget } from './docker-files-window';

const server={id:'ssh',name:'Docker',hostKeyStatus:'trusted'} as SshProfileDTO;
describe('janela independente de arquivos Docker',()=>{
  it('valida origens, perfis e mantém uma janela com fila de abas',()=>{
    const main={webContents:{send:vi.fn()},isDestroyed:()=>false};
    const closeOwner=vi.fn();
    const hub=new DockerFilesWindow({closeOwner} as never,main as never,'/tmp',()=>[server],()=>true);
    const volume={kind:'volume',id:'data',name:'Dados'};
    expect(()=>parseDockerFilesTarget({...volume,id:'/etc'})).toThrow();
    expect(()=>hub.open({send:vi.fn()},{profileId:'ssh',target:volume})).toThrow();
    expect(()=>hub.open(main.webContents,{profileId:'unknown',target:volume})).toThrow();
    hub.open(main.webContents,{profileId:'ssh',target:volume});
    hub.open(main.webContents,{profileId:'ssh',target:{kind:'image',id:'sha256:'+'a'.repeat(64),name:'Imagem'}});
    expect(windows).toHaveLength(1);
    const win=windows[0]!;
    expect(win.options).toMatchObject({show:false,webPreferences:{contextIsolation:true,sandbox:true,additionalArguments:['--ivm-docker-files']}});
    // Nenhum evento ready-to-show, carregamento da página ou conexão Docker foi concluído.
    expect(win.isVisible()).toBe(true);
    expect(win.calls[0]).toBe('show');
    expect(win.calls.find(call=>call.startsWith('load:'))).toMatch(/renderer[\\/]docker-files\.html$/);
    expect(win.calls.filter(call=>call.startsWith('load:'))).toHaveLength(1);
    expect(hub.isOwner(win.webContents)).toBe(true);
    handlers.get(DOCKER_FILES_IPC.ready)!({sender:main.webContents,senderFrame:{}});
    expect(win.webContents.send).not.toHaveBeenCalled();
    handlers.get(DOCKER_FILES_IPC.ready)!({sender:win.webContents,senderFrame:win.webContents.mainFrame});
    expect(win.webContents.send).toHaveBeenCalledTimes(2);
    expect(hub.allows(IPC_CHANNELS.docker,{profileId:'ssh',action:'inspectContainer'})).toBe(true);
    expect(hub.allows(IPC_CHANNELS.docker,{profileId:'ssh',action:'delete'})).toBe(false);
    expect(hub.allows(IPC_CHANNELS.sshProfilesList,undefined)).toBe(false);
    expect(hub.allows(IPC_CHANNELS.sftpOpen,{profileId:'ssh'})).toBe(false);
    expect(hub.allows(IPC_CHANNELS.sftpOpen,{profileId:'unknown',dockerStorage:{kind:'volume',id:'data'}})).toBe(false);
    expect(hub.allows(IPC_CHANNELS.sftpOpen,{profileId:'ssh',dockerStorage:{kind:'volume',id:'data'}})).toBe(true);
    hub.open(main.webContents,{profileId:'ssh',target:volume});
    expect(win.webContents.send).toHaveBeenCalledTimes(3);
    win.destroy();
    expect(closeOwner).toHaveBeenCalledWith(win.webContents);
  });
});
