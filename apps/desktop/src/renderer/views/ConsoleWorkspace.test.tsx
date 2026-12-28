import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import type {ConsoleWindowContext,ConsoleWorkspaceContext,IvmApi,VmRef} from '@ivm/shared';
import {ConsoleWorkspace} from './ConsoleWorkspace';
const lifecycle=vi.hoisted(()=>({mount:vi.fn(),unmount:vi.fn()}));
vi.mock('./ConsoleView',async()=>{
  const {useEffect}=await import('react');
  return {ConsoleView:({vmName,active}:{vmName:string;active:boolean})=>{
    useEffect(()=>{lifecycle.mount(vmName);return()=>{lifecycle.unmount(vmName);};},[vmName]);
    return <span>{vmName} {active?'ativo':'inativo'}</span>;
  }};
});
const a:ConsoleWindowContext={connectionId:'c1',vmId:'c1:a',vmName:'Windows',powered:true,clipboardEnabled:true};
const b:ConsoleWindowContext={connectionId:'c1',vmId:'c1:b',vmName:'Kali Linux',powered:true,clipboardEnabled:true};
const state=(tabs:ConsoleWindowContext[],active:ConsoleWindowContext,revision:number):ConsoleWorkspaceContext=>({tabs,activeId:JSON.stringify([active.connectionId,active.vmId]),revision});
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('monta sessões uma vez, alterna, destaca e fecha uma aba sem remontar a restante',async()=>{
  let onChange:(s:ConsoleWorkspaceContext)=>void=()=>undefined;
  const select=vi.fn(async(req:VmRef)=>{onChange(state([a,b],req.vmId===a.vmId?a:b,2));return {ok:true as const,data:null};});
  const detach=vi.fn(async()=>{onChange(state([a],a,3));return {ok:true as const,data:null};});
  const close=vi.fn(async()=>({ok:true as const,data:null}));
  window.ivm={getConsoleWindowContext:async()=>({ok:true,data:state([a,b],a,1)}),
    onConsoleWindowChanged:(cb:(state:ConsoleWorkspaceContext)=>void)=>{onChange=cb;return()=>undefined;},selectConsoleTab:select,detachConsoleTab:detach,closeConsoleTab:close} as unknown as IvmApi;
  render(<ConsoleWorkspace/>);
  const windows=await screen.findByRole('tab',{name:'Windows'});
  expect(windows.getAttribute('aria-selected')).toBe('true');
  // A aba pode aparecer no DOM antes de os efeitos passivos das sessões rodarem.
  // Sincronize com o ciclo de vida real, sem depender da velocidade do host.
  await waitFor(()=>{
    expect(lifecycle.mount).toHaveBeenCalledTimes(2);
    expect(lifecycle.mount).toHaveBeenCalledWith('Windows');
    expect(lifecycle.mount).toHaveBeenCalledWith('Kali Linux');
  },{timeout:5000});
  fireEvent.click(screen.getByRole('tab',{name:'Kali Linux'}));
  await waitFor(()=>expect(screen.getByRole('tab',{name:'Kali Linux'}).getAttribute('aria-selected')).toBe('true'),{timeout:5000});
  expect(lifecycle.unmount).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith({connectionId:b.connectionId,vmId:b.vmId});
  fireEvent.click(screen.getByRole('button',{name:'Separar aba Kali Linux'}));
  await waitFor(()=>{
    expect(screen.queryByRole('tab',{name:'Kali Linux'})).toBeNull();
    expect(lifecycle.unmount).toHaveBeenCalledTimes(1);
    expect(lifecycle.unmount).toHaveBeenCalledWith('Kali Linux');
    expect(lifecycle.mount).toHaveBeenCalledTimes(2);
  },{timeout:5000});
  fireEvent(screen.getByRole('tab',{name:'Windows'}),new MouseEvent('auxclick',{button:1,bubbles:true}));
  expect(close).toHaveBeenCalledWith({connectionId:a.connectionId,vmId:a.vmId});
  // Evento antigo recebido atrasado não pode recriar uma aba fechada.
  act(()=>onChange(state([a,b],b,2)));
  expect(screen.queryByRole('tab',{name:'Kali Linux'})).toBeNull();
},20000);
