import { beforeEach, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_EVENTS, IPC_SEND, type ConnectionDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

const openExternal=vi.hoisted(()=>vi.fn(async(_url:string)=>undefined));
const windows=vi.hoisted(()=>[] as Array<{options:unknown;webContents:SenderLike;destroy():void;isDestroyed():boolean;setFullScreen:(enabled:boolean)=>void}>);
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events');
  class MockWindow extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{send:vi.fn(),setWindowOpenHandler:vi.fn()});
    setFullScreen=vi.fn();
    dead=false;
    constructor(public options:unknown){super();windows.push(this);}
    isDestroyed(){return this.dead;}
    isMinimized(){return false;}
    show(){}
    focus(){}
    removeMenu(){}
    loadFile(){return Promise.resolve();}
    destroy(){this.dead=true;this.emit('closed');}
  }
  return {BrowserWindow:MockWindow,dialog:{showErrorBox:vi.fn()},shell:{openExternal}};
});
vi.mock('./window-layout',()=>({applicationIcon:()=>undefined,windowLayout:()=>({restored:{x:0,y:0,width:1000,height:600},track:()=>undefined})}));
import { ConsoleWindows } from './console-window';

beforeEach(()=>{windows.length=0;openExternal.mockReset().mockResolvedValue(undefined);});
const a={connectionId:'c1',vmId:'c1:1'},b={connectionId:'c1',vmId:'c1:2'},c={connectionId:'c1',vmId:'c1:3'};
function setup(){
  const main={webContents:{send:vi.fn()},isDestroyed:()=>false,setFullScreen:vi.fn()};
  const connection={id:'c1',platform:'esxi',enabled:true,tlsStatus:'trusted',readOnly:false,host:'192.168.1.50',port:443} as ConnectionDTO;
  const svc={listConnections:()=>[connection],getVmDetails:vi.fn(async()=>({name:'Lab',powerState:'on',clipboardEnabled:false}))};
  const hub={closeOwner:vi.fn(),closeVm:vi.fn()};
  return {main,hub,connection,svc,manager:new ConsoleWindows(svc as never,hub,main as never,'/tmp')};
}
it('agrupa consoles, evita duplicados e restringe acesso às VMs de cada janela',async()=>{
  const {main,manager,hub}=setup();
  await expect(manager.open({send:vi.fn()},a)).rejects.toThrow(/Origem/);
  await Promise.all([manager.open(main.webContents,a),manager.open(main.webContents,a)]);
  await manager.open(main.webContents,b);
  expect(windows).toHaveLength(1);
  const first=windows[0]!;
  expect(first.options).toMatchObject({webPreferences:{contextIsolation:true,sandbox:true,additionalArguments:['--ivm-console']}});
  expect(manager.context(first.webContents).tabs).toMatchObject([a,b]);
  expect(first.webContents.send).toHaveBeenCalledWith(IPC_EVENTS.consoleWindowChanged,expect.objectContaining({tabs:expect.arrayContaining([expect.objectContaining(b)])}));
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,a)).toBe(true);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,b)).toBe(true);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,c)).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleWindowDetach,c)).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.vmRemove,a)).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.connectionsList,{})).toBe(false);
  expect(manager.allowsSend(first.webContents,IPC_SEND.consoleSend)).toBe(true);
  expect(manager.allowsSend(first.webContents,IPC_SEND.sshWrite)).toBe(false);
  manager.select(first.webContents,a);
  expect(manager.context(first.webContents).activeId).toBe(JSON.stringify([a.connectionId,a.vmId]));
  manager.detach(first.webContents,a);
  expect(windows).toHaveLength(2);
  const second=windows[1]!;
  expect(manager.context(first.webContents).tabs).toMatchObject([b]);
  expect(manager.context(second.webContents).tabs).toMatchObject([a]);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,a)).toBe(false);
  expect(manager.allows(second.webContents,IPC_CHANNELS.consoleOpen,b)).toBe(false);
  expect(hub.closeVm).toHaveBeenCalledWith(first.webContents,expect.objectContaining(a));
  expect(hub.closeOwner).not.toHaveBeenCalled();
  await manager.open(main.webContents,a); // já destacada, não duplica
  expect(windows).toHaveLength(2);
  await manager.open(main.webContents,c);
  expect(manager.context(first.webContents).tabs).toMatchObject([b,c]);
  manager.closeTab(first.webContents,b);
  expect(manager.context(first.webContents).tabs).toMatchObject([c]);
  first.destroy();
  expect(hub.closeOwner).toHaveBeenCalledWith(first.webContents);
  expect(manager.isOwner(first.webContents)).toBe(false);
  expect(manager.isOwner(second.webContents)).toBe(true);
  manager.destroy();
});
it('tela cheia nativa afeta apenas a janela autorizada e aceita restaurar',async()=>{
  const {main,manager}=setup();
  await manager.open(main.webContents,a);
  const first=windows[0]!;
  manager.fullscreen(first.webContents,true);
  manager.fullscreen(first.webContents,false);
  expect(first.setFullScreen).toHaveBeenNthCalledWith(1,true);
  expect(first.setFullScreen).toHaveBeenNthCalledWith(2,false);
  expect(main.setFullScreen).not.toHaveBeenCalled();
  expect(()=>manager.fullscreen({send:vi.fn()},true)).toThrow(/não autorizada/);
  expect(()=>manager.fullscreen(first.webContents,'true')).toThrow(/inválido/);
  manager.fullscreen(main.webContents,true);
  expect(main.setFullScreen).toHaveBeenCalledWith(true);
  manager.destroy();
});


it('abre a VM ativa no VMRC instalado sem senha/ticket e sem fechar ou reconectar o console integrado',async()=>{
  const {main,manager,hub}=setup();
  await manager.open(main.webContents,a);
  await manager.open(main.webContents,b);
  const first=windows[0]!;
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleVmrcOpen,a)).toBe(false);
  await expect(manager.openVmrc(first.webContents,a)).rejects.toThrow(/não autorizada/);
  await expect(manager.openVmrc({send:vi.fn()},b)).rejects.toThrow(/não autorizada/);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleVmrcOpen,b)).toBe(true);
  await manager.openVmrc(first.webContents,{...b,host:'host-injetado',url:'https://host-injetado'});
  expect(openExternal).toHaveBeenCalledTimes(1);
  expect(openExternal).toHaveBeenCalledWith('vmrc://192.168.1.50:443/?moid=2');
  expect(manager.context(first.webContents).tabs).toHaveLength(2);
  expect(hub.closeVm).not.toHaveBeenCalled();
  expect(hub.closeOwner).not.toHaveBeenCalled();
  await manager.openVmrc(main.webContents,a);
  expect(openExternal).toHaveBeenLastCalledWith('vmrc://192.168.1.50:443/?moid=1');
  manager.destroy();
});
it('bloqueia modo somente leitura, VM desligada, destino/ID inválidos e endereço não confiável',async()=>{
  const {main,manager,connection,svc}=setup();
  connection.readOnly=true;
  await expect(manager.openVmrc(main.webContents,a)).rejects.toThrow(/somente leitura/);
  connection.readOnly=false;connection.tlsStatus='pending';
  await expect(manager.openVmrc(main.webContents,a)).rejects.toThrow(/não confiável/);
  connection.tlsStatus='trusted';connection.host='host@outro';
  await expect(manager.openVmrc(main.webContents,a)).rejects.toThrow(/Endereço ESXi inválido/);
  connection.host='192.168.1.50';
  await expect(manager.openVmrc(main.webContents,{connectionId:'c1',vmId:'c1:1&foo=bar'})).rejects.toThrow(/Identificador/);
  svc.getVmDetails.mockResolvedValueOnce({name:'Lab',powerState:'off',clipboardEnabled:false});
  await expect(manager.openVmrc(main.webContents,a)).rejects.toThrow(/Ligue/);
  expect(openExternal).not.toHaveBeenCalled();
});
it('formata IPv6, respeita a porta do cadastro e trata falha de abertura sem expor detalhes do sistema',async()=>{
  const {main,manager,connection}=setup();
  connection.host='2001:db8::1';connection.port=8443;
  await manager.openVmrc(main.webContents,a);
  expect(openExternal).toHaveBeenCalledWith('vmrc://[2001:db8::1]:8443/?moid=1');
  openExternal.mockRejectedValueOnce(new Error('erro interno do shell'));
  await expect(manager.openVmrc(main.webContents,a)).rejects.toThrow(/Instale o VMRC/);
});
