import { expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_EVENTS, type ConnectionDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

const windows=vi.hoisted(()=>[] as Array<{
  options:unknown;webContents:SenderLike;calls:string[];destroy():void;close():void;isDestroyed():boolean;
}>);
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events');
  class MockWindow extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{send:vi.fn(),setWindowOpenHandler:vi.fn()});
    dead=false;visible=false;calls:string[]=[];
    constructor(public options:unknown){super();windows.push(this);}
    isDestroyed(){return this.dead;}
    removeMenu(){}
    isVisible(){return this.visible;}
    isMinimized(){return false;}
    show(){this.visible=true;this.calls.push('show');}
    focus(){this.calls.push('focus');}
    loadFile(path:string){this.calls.push('load:'+path);return Promise.resolve();}
    close(){let prevented=false;this.emit('close',{preventDefault:()=>{prevented=true;}});if(!prevented)this.destroy();}
    destroy(){this.dead=true;this.emit('closed');}
  }
  return {BrowserWindow:MockWindow,dialog:{showMessageBox:vi.fn(),showErrorBox:vi.fn()}};
});
vi.mock('./window-layout',()=>({applicationIcon:()=>undefined,windowLayout:()=>({restored:{x:0,y:0,width:1000,height:600},track:()=>undefined})}));
import { EsxiDatastoreWindows } from './esxi-datastore-window';

it('mantém uma janela nativa por datastore, restringe IPC, evita fechar em transferência e atualiza inventário',async()=>{
  const main={webContents:{send:vi.fn()},isDestroyed:()=>false};
  const connection={id:'c1',name:'Lab',platform:'esxi',enabled:true,tlsStatus:'trusted'} as ConnectionDTO;
  const ds1={id:'c1:ds1',name:'Primeiro',accessible:true,capacity:1000,freeSpace:900};
  const ds2={id:'c1:ds2',name:'Segundo',accessible:true,capacity:1000,freeSpace:500};
  const service={listConnections:()=>[connection],esxiDatastore:vi.fn(async()=>[ds1,ds2])};
  const manager=new EsxiDatastoreWindows(service as never,main as never,'/tmp');
  const a={connectionId:'c1',datastoreId:ds1.id},b={connectionId:'c1',datastoreId:ds2.id};
  await expect(manager.open({send:vi.fn()},a)).rejects.toThrow(/Origem/);
  await Promise.all([manager.open(main.webContents,a),manager.open(main.webContents,a)]);
  await manager.open(main.webContents,b);
  expect(windows).toHaveLength(2);
  const first=windows[0]!,second=windows[1]!;
  expect(first.options).toMatchObject({webPreferences:{contextIsolation:true,sandbox:true,additionalArguments:['--ivm-esxi-datastore']}});
  expect(first.calls.find(x=>x.startsWith('load:'))).toMatch(/renderer[\\/]esxi-datastore\.html$/);
  expect(manager.context(first.webContents).datastore.id).toBe(ds1.id);
  expect(manager.context(second.webContents).datastore.id).toBe(ds2.id);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{...a,action:'browse'})).toBe(true);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{...b,action:'browse'})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{connectionId:'other',action:'stores'})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.vmPower,{})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{connectionId:'c1',action:'selectLocal'})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{connectionId:'c1',action:'recentLocal'})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{connectionId:'c1',action:'selectRecent',recentId:'x'})).toBe(false);
  expect(manager.allows(first.webContents,IPC_CHANNELS.esxiDatastore,{connectionId:'c1',action:'deploy',options:{datastoreId:'other:ds'}})).toBe(false);
  await expect(manager.run(first.webContents,{...b,action:'upload'},async()=>null)).rejects.toThrow();
  let done!:()=>void;
  const operation=manager.run(first.webContents,{connectionId:'c1',action:'deploy',options:{datastoreId:ds2.id}},()=>new Promise<void>(r=>{done=r;}));
  first.close();
  expect(first.isDestroyed()).toBe(false);
  expect(manager.closeBeforeExit()).toBe(false);
  done();await operation;
  expect(main.webContents.send).toHaveBeenCalledWith(IPC_EVENTS.esxiInventoryChanged);
  expect(manager.closeBeforeExit()).toBe(true);
  expect(first.isDestroyed()&&second.isDestroyed()).toBe(true);
  expect(manager.isOwner(first.webContents)).toBe(false);
});

it('impede encerrar o aplicativo durante uma importação iniciada pelo cabeçalho ESXi',async()=>{
  const main={webContents:{send:vi.fn()},isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true,focus:vi.fn()};
  const manager=new EsxiDatastoreWindows({} as never,main as never,'/tmp');
  let done!:()=>void;
  const pending=manager.run(main.webContents,{connectionId:'c1',action:'deploy'},()=>new Promise<void>(r=>{done=r;}));
  expect(manager.closeBeforeExit()).toBe(false);
  done();await pending;
  expect(manager.closeBeforeExit()).toBe(true);
});
