import { expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_SEND, type ConnectionDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

const windows=vi.hoisted(()=>[] as Array<{options:unknown;webContents:SenderLike;destroy():void;isDestroyed():boolean}>);
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events');
  class MockWindow extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{send:vi.fn(),setWindowOpenHandler:vi.fn()});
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
  return {BrowserWindow:MockWindow,dialog:{showErrorBox:vi.fn()}};
});
vi.mock('./window-layout',()=>({applicationIcon:()=>undefined,windowLayout:()=>({restored:{x:0,y:0,width:1000,height:600},track:()=>undefined})}));
import { ConsoleWindows } from './console-window';

it('console nativo mantém a VM vinculada, restringe IPC e fecha as próprias sessões',async()=>{
  const main={webContents:{send:vi.fn()},isDestroyed:()=>false};
  const connection={id:'c1',platform:'esxi',enabled:true,tlsStatus:'trusted'} as ConnectionDTO;
  const svc={listConnections:()=>[connection],getVmDetails:vi.fn(async()=>({name:'Lab',powerState:'on',clipboardEnabled:false}))};
  const hub={closeOwner:vi.fn()};
  const manager=new ConsoleWindows(svc as never,hub,main as never,'/tmp');
  const a={connectionId:'c1',vmId:'c1:1'},b={connectionId:'c1',vmId:'c1:2'};
  await expect(manager.open({send:vi.fn()},a)).rejects.toThrow(/Origem/);
  await Promise.all([manager.open(main.webContents,a),manager.open(main.webContents,a)]);
  await manager.open(main.webContents,b);
  expect(windows).toHaveLength(2);
  const first=windows[0]!,second=windows[1]!;
  expect(first.options).toMatchObject({webPreferences:{contextIsolation:true,sandbox:true,additionalArguments:['--ivm-console']}});
  expect(manager.context(first.webContents)).toMatchObject(a);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,a)).toBe(true);
  expect(manager.allows(first.webContents,IPC_CHANNELS.consoleOpen,b)).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.vmRemove,a)).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.connectionsList,{})).toBe(false);
  expect(manager.allowsSend(first.webContents,IPC_SEND.consoleSend)).toBe(true);
  expect(manager.allowsSend(first.webContents,IPC_SEND.sshWrite)).toBe(false);
  first.destroy();
  expect(hub.closeOwner).toHaveBeenCalledWith(first.webContents);
  expect(manager.isOwner(first.webContents)).toBe(false);
  expect(manager.isOwner(second.webContents)).toBe(true);
  manager.destroy();
});
