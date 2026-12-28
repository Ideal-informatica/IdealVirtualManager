import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import type { ConnectionDTO, EsxiDatastoreRequest, EsxiDatastoreResponse, IpcResult } from '@ivm/shared';
import { DatastoreView } from './views/DatastoreView';
import { EsxiLocalImport } from './views/EsxiLocalImport';
import { DatastoreCatalog, datastoreForecast } from './views/DatastoreCatalog';
const old=window.ivm;
afterEach(()=>{cleanup();vi.restoreAllMocks();window.ivm=old;});
const host:ConnectionDTO={id:'c1',name:'ESXi',platform:'esxi',host:'192.168.1.2',port:443,username:'root',readOnly:false,enabled:true,tlsStatus:'trusted',hasSecret:true,status:'connected',createdAt:'',updatedAt:''};
function setup(connection=host, local=false){
  const api=vi.fn(async(req:EsxiDatastoreRequest):Promise<IpcResult<EsxiDatastoreResponse>>=>{
    let data:EsxiDatastoreResponse=null;
    if(req.action==='stores'||req.action==='importStores')data=[{id:'c1:ds',name:'storage',capacity:1000,freeSpace:800,accessible:true}];
    if(req.action==='browse')data=req.path===''?[{name:'backup',path:'backup',kind:'directory',size:null,modifiedAt:null}]:[{name:'vm.ova',path:'backup/vm.ova',kind:'file',size:100,modifiedAt:null}];
    if(req.action==='inspectRemote')data={name:'vm.ova',format:'ova',origin:'datastore',token:'remote',path:req.path,datastoreId:req.datastoreId,networks:['origem']};
    if(req.action==='networks')data=[{id:'c1:net',name:'VM Network',connectionId:'c1'}];
    if(req.action==='recentLocal')data=[{id:'recent',name:'saved.ova',path:'/backups/saved.ova',selectedAt:'2026-12-27T00:00:00Z',importedAt:'2026-12-27T00:01:00Z'}];
    if(req.action==='selectRecent')data={name:'saved.ova',format:'ova',origin:'local',token:'recent-token',networks:[]};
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
it('navega por teclado e implanta OVA remoto sem confirmação redundante e com rede de destino',async()=>{
  const api=setup();
  const folder=await screen.findByText('backup');
  fireEvent.click(folder);fireEvent.keyDown(folder.closest('tr')!,{key:'ArrowRight'});
  const file=await screen.findByText('vm.ova');fireEvent.click(file);
  fireEvent.click(screen.getByRole('button',{name:'Implantar selecionado'}));
  await screen.findByRole('dialog',{name:'Implantar máquina virtual'});
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button',{name:'Implantar'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith({connectionId:'c1',action:'deploy',token:'remote',confirmed:true,options:{datastoreId:'c1:ds',name:'vm',provisioning:'thin',ignoreIso:false,networks:[{source:'origem',networkId:'c1:net'}]}}));
  expect(await screen.findByText('Máquina criada')).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
});
it('implanta VMX vindo do seletor de arquivos, usando apenas token da origem',async()=>{
  const api=setup(host,true);
  fireEvent.click(screen.getByRole('button',{name:'Importar OVA'}));
  await screen.findByRole('dialog',{name:'Importações recentes'});
  expect(api.mock.calls.some(([r])=>r.action==='selectLocal')).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Selecionar arquivo…'}));
  await screen.findByRole('dialog',{name:'Importar backup VMX'});
  vi.spyOn(window,'confirm').mockReturnValue(false);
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

it('seleciona um arquivo do histórico sem solicitar o seletor nativo e permite configurar novo nome',async()=>{
  const api=setup(host,true);
  fireEvent.click(screen.getByRole('button',{name:'Importar OVA'}));
  fireEvent.click(await screen.findByRole('button',{name:/^saved\.ova/}));
  await screen.findByRole('dialog',{name:'Importar OVA'});
  fireEvent.change(screen.getByLabelText('Nome da máquina'),{target:{value:'Nova VM'}});
  expect(api).toHaveBeenCalledWith({action:'selectRecent',connectionId:'c1',recentId:'recent'});
  expect(api.mock.calls.some(([r])=>r.action==='selectLocal')).toBe(false);
  vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button',{name:'Importar'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith(expect.objectContaining({action:'deploy',token:'recent-token',options:expect.objectContaining({name:'Nova VM',ignoreIso:false})})));
});
it('mostra previsão acima da capacidade e mantém ausência de dados como desconhecida',async()=>{
  const base={id:'c1:ds',name:'storage',capacity:1000,freeSpace:200,accessible:true};
  expect(datastoreForecast({...base,uncommitted:400})).toEqual({used:800,projected:1200,remaining:-200});
  expect(datastoreForecast(base)?.projected).toBeNull();
  window.ivm={...old,esxiDatastore:vi.fn(async()=>({ok:true as const,data:[{...base,uncommitted:400}]}))};
  render(<DatastoreCatalog connection={host}/>);
  expect(await screen.findByText('Excede a capacidade',{exact:false})).toBeTruthy();
  expect(screen.getByText('Faltariam 200 B')).toBeTruthy();
});

it('envia pedido de cancelamento ao backend e espera confirmação da importação',async()=>{
  const api=setup(host,true);
  let finish!:(r:IpcResult<EsxiDatastoreResponse>)=>void;
  const original=api.getMockImplementation()!;
  api.mockImplementation(req=>req.action==='deploy'?new Promise(r=>{finish=r;}):original(req));
  fireEvent.click(screen.getByRole('button',{name:'Importar OVA'}));
  fireEvent.click(await screen.findByRole('button',{name:/^saved\.ova/}));
  await screen.findByRole('dialog',{name:'Importar OVA'});
  vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button',{name:'Importar'}));
  fireEvent.click(await screen.findByRole('button',{name:'Cancelar importação'}));
  expect(api).toHaveBeenCalledWith({action:'cancelDeploy',connectionId:'c1',token:'recent-token'});
  expect(screen.getByRole('button',{name:'Cancelando…'})).toHaveProperty('disabled',true);
  finish({ok:true,data:{cancelled:true,message:'Importação cancelada pelo usuário.',warnings:[]}});
  expect(await screen.findByText('Importação cancelada pelo usuário.')).toBeTruthy();
});

it('formata o tempo ligado com dias, horas, minutos e segundos',async()=>{
  const {uptime}=await import('./views/EsxiServerInfo');
  const boot='2026-12-20T00:00:00Z';
  expect(uptime(boot,Date.parse(boot)+(7*86400+10*3600+53*60+22)*1000)).toBe('7d 10:53:22');
  expect(uptime(boot,Date.parse(boot)+1000)).toBe('0d 00:00:01');
  expect(uptime(null,Date.now())).toBe('—');
});

it('mostra tarefas do TaskManager no painel recolhível e não usa histórico local',async()=>{
  const {EsxiTasksView}=await import('./views/EsxiTasksView');
  localStorage.removeItem('ivm.esxi.tasks.visible');
  const api=vi.fn(async()=>({ok:true as const,data:{observedAt:'2026-12-27T08:00:01Z',tasks:[{id:'haTask-123',descriptionId:'VirtualMachine.powerOn',target:'DNS Server',user:'outro-admin',state:'running' as const,queueTime:'2026-12-27T08:00:00Z',startedAt:'2026-12-27T08:00:01Z',finishedAt:null,progress:42,message:null}]}}));
  window.ivm={...old,esxiDatastore:api};
  render(<EsxiTasksView connection={host}/>);
  expect(await screen.findByText('outro-admin')).toBeTruthy();
  expect(screen.getByText('Ligar VM')).toBeTruthy();
  expect(screen.getByText('42%')).toBeTruthy();
  expect(api).toHaveBeenCalledWith({action:'serverTasks',connectionId:'c1'});
  fireEvent.click(screen.getByRole('button',{name:'Ocultar tarefas'}));
  expect(screen.queryByRole('table',{name:'Tarefas nativas do servidor ESXi'})).toBeNull();
  expect(screen.getByRole('button',{name:'Mostrar tarefas'})).toBeTruthy();
  localStorage.removeItem('ivm.esxi.tasks.visible');
});


it('exibe percentual de preparação do servidor separado dos bytes enviados',async()=>{
  const {EsxiTransferProgress}=await import('./views/EsxiTransferProgress');
  const progress={connectionId:'c1',phase:'Aguardando NFC',item:'DNS Server',transferred:0,total:null,initializationProgress:42};
  const view=render(<EsxiTransferProgress progress={progress} fallback="" onCancel={()=>undefined}/>);
  expect(screen.getByText('Preparação no ESXi: 42%')).toBeTruthy();
  expect(screen.getByText('Transferência ainda não iniciada')).toBeTruthy();
  expect(screen.getByRole('progressbar',{name:'Preparação no ESXi'})).toHaveProperty('value',42);
  view.rerender(<EsxiTransferProgress progress={{...progress,initializationProgress:null}} fallback="" onCancel={()=>undefined}/>);
  expect(screen.getByText('Preparação nativa em andamento')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Cancelar importação'})).toHaveProperty('disabled',false);
});

it('diferencia UP/DOWN em MB/s, percentual e previsão, sem reutilizar a velocidade de outra etapa',async()=>{
  const {EsxiTransferProgress}=await import('./views/EsxiTransferProgress');
  const progress={connectionId:'c1',phase:'Importando OVF/OVA',item:'disk.vmdk',transferred:50_000_000,total:200_000_000,transferDirection:'upload' as const,bytesPerSecond:50_000_000,remainingSeconds:3};
  const view=render(<EsxiTransferProgress progress={progress} fallback=""/>);
  expect(screen.getByLabelText('Velocidade de envio').textContent).toBe('50,0 MB/s');
  expect(screen.getByLabelText('Velocidade de recebimento').textContent).toBe('—');
  expect(screen.getByText('25,0%')).toBeTruthy();
  expect(screen.getByText('50,0 MB / 200,0 MB')).toBeTruthy();
  expect(screen.getByText('3 s')).toBeTruthy();
  view.rerender(<EsxiTransferProgress progress={{...progress,phase:'Baixando',transferDirection:'download',bytesPerSecond:80_000_000}} fallback=""/>);
  expect(screen.getByLabelText('Velocidade de recebimento').textContent).toBe('80,0 MB/s');
  expect(screen.getByLabelText('Velocidade de envio').textContent).toBe('—');
  view.rerender(<EsxiTransferProgress progress={{...progress,bytesPerSecond:0,remainingSeconds:undefined}} fallback=""/>);
  expect(screen.getByLabelText('Velocidade de envio').textContent).toBe('0,0 MB/s');
  expect(screen.getByText('Sem transferência neste instante')).toBeTruthy();
  expect(screen.queryByText('3 s')).toBeNull();
  view.rerender(<EsxiTransferProgress progress={{...progress,total:null,remainingSeconds:undefined}} fallback=""/>);
  expect(screen.queryByText('25,0%')).toBeNull();
  expect(screen.getByText('Tamanho total desconhecido')).toBeTruthy();
});
