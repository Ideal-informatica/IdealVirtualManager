import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import type { ConnectionDTO, EsxiDatastoreRequest, EsxiDatastoreResponse, IpcResult } from '@ivm/shared';
import { DatastoreView } from './views/DatastoreView';
import { EsxiLocalImport } from './views/EsxiLocalImport';
const old=window.ivm;
afterEach(()=>{cleanup();vi.restoreAllMocks();window.ivm=old;});
const host:ConnectionDTO={id:'c1',name:'ESXi',platform:'esxi',host:'192.168.1.2',port:443,username:'root',readOnly:false,enabled:true,tlsStatus:'trusted',hasSecret:true,status:'connected',createdAt:'',updatedAt:''};
function setup(connection=host, local=false){
  const api=vi.fn(async(req:EsxiDatastoreRequest):Promise<IpcResult<EsxiDatastoreResponse>>=>{
    let data:EsxiDatastoreResponse=null;
    if(req.action==='stores')data=[{id:'c1:ds',name:'storage',capacity:1000,freeSpace:800,accessible:true}];
    if(req.action==='browse')data=req.path===''?[{name:'backup',path:'backup',kind:'directory',size:null,modifiedAt:null}]:[{name:'vm.ova',path:'backup/vm.ova',kind:'file',size:100,modifiedAt:null}];
    if(req.action==='inspectRemote')data={name:'vm.ova',format:'ova',origin:'datastore',token:'remote',path:req.path,datastoreId:req.datastoreId,networks:['origem']};
    if(req.action==='networks')data=[{id:'c1:net',name:'VM Network',connectionId:'c1'}];
    if(req.action==='selectLocal')data={name:'saved.vmx',format:'vmx',origin:'local',token:'local',networks:[]};
    if(req.action==='deploy')data={message:'Máquina criada',warnings:[]};
    return {ok:true,data};
  });
  window.ivm={...old,esxiDatastore:api};
  const datastore={id:"c1:ds",name:"storage",capacity:1000,freeSpace:800,accessible:true};
  const onChanged=vi.fn();
  if(local)render(<EsxiLocalImport connection={connection} onChanged={onChanged}/>);
  else render(<DatastoreView context={{connection,datastore,stores:[datastore]}}/>);
  return api;
}
it('navega por teclado e implanta OVA remoto com confirmação e rede de destino',async()=>{
  const api=setup();
  const folder=await screen.findByText('backup');
  fireEvent.click(folder);fireEvent.keyDown(folder.closest('tr')!,{key:'ArrowRight'});
  const file=await screen.findByText('vm.ova');fireEvent.click(file);
  fireEvent.click(screen.getByRole('button',{name:'Implantar selecionado'}));
  await screen.findByRole('dialog',{name:'Implantar máquina virtual'});
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button',{name:'Implantar'}));
  expect(api.mock.calls.some(([r])=>r.action==='deploy')).toBe(false);
  confirm.mockReturnValue(true);fireEvent.click(screen.getByRole('button',{name:'Implantar'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith({connectionId:'c1',action:'deploy',token:'remote',confirmed:true,options:{datastoreId:'c1:ds',name:'vm',provisioning:'thin',networks:[{source:'origem',networkId:'c1:net'}]}}));
  expect(await screen.findByText('Máquina criada')).toBeTruthy();
});
it('implanta VMX vindo do seletor de arquivos, usando apenas token da origem',async()=>{
  const api=setup(host,true);
  fireEvent.click(screen.getByRole('button',{name:'Importar OVA'}));
  await screen.findByRole('dialog',{name:'Importar backup VMX'});
  vi.spyOn(window,'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByRole('button',{name:'Importar'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith(expect.objectContaining({action:'deploy',token:'local',options:expect.objectContaining({name:'saved'})})));
});
it('mantém as operações de escrita desabilitadas em uma conexão somente leitura',async()=>{
  setup({...host,readOnly:true});await screen.findByText('backup');
  expect(screen.queryByRole('button',{name:'Implantar do computador'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Importar OVA'})).toBeNull();
  expect((screen.getByRole('button',{name:'＋ Pasta'}) as HTMLButtonElement).disabled).toBe(true);
});

it('bloqueia importações locais em conexões somente leitura',()=>{
  setup({...host,readOnly:true},true);
  expect((screen.getByRole('button',{name:'Importar OVA'}) as HTMLButtonElement).disabled).toBe(true);
});
