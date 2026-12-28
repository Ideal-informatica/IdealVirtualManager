import { useEffect, useRef, useState } from 'react';
import type { ConsoleWindowContext, ConsoleWorkspaceContext, IpcResult, VmRef } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { VmIcon, VmIconButton } from '../vm-icons';
import { ConsoleView } from './ConsoleView';

const keyOf=(ref:VmRef)=>JSON.stringify([ref.connectionId,ref.vmId]);

function ConsolePane({tab,active,id}:{tab:ConsoleWindowContext;active:boolean;id:string}){
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(''),2200);return()=>window.clearTimeout(timer);},[notice]);
  return <section className="console-tab-pane" role="tabpanel" id={id} aria-labelledby={id+'-tab'} hidden={!active}>
    {error&&<p role="alert" className="error-text">{error}</p>}
    {notice&&<p role="status" className="console-pane-notice">{notice}</p>}
    <ConsoleView {...tab} active={active} canEdit={false} onClipboardEnabled={()=>undefined} onNotice={setNotice} onError={setError}/>
  </section>;
}
export function ConsoleWorkspace(){
  const [state,setState]=useState<ConsoleWorkspaceContext>();
  const [error,setError]=useState<string|null>(null);
  const strip=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let mounted=true;
    const update=(next:ConsoleWorkspaceContext)=>{if(mounted)setState(old=>!old||next.revision>=old.revision?next:old);};
    const unsubscribe=window.ivm.onConsoleWindowChanged?.(update);
    const get=window.ivm.getConsoleWindowContext;
    if(get)void unwrap(get()).then(update).catch(e=>{if(mounted)setError(errorMessage(e));});
    else setError('Janela de console indisponível.');
    return()=>{mounted=false;unsubscribe?.();};
  },[]);
  const action=async(fn:((req:VmRef)=>Promise<IpcResult<null>>)|undefined,tab:ConsoleWindowContext)=>{
    if(!fn)return;
    setError(null);
    try{await unwrap(fn({connectionId:tab.connectionId,vmId:tab.vmId}));}
    catch(e){setError(errorMessage(e));}
  };
  const select=(tab:ConsoleWindowContext)=>void action(window.ivm.selectConsoleTab,tab);
  const close=(tab:ConsoleWindowContext)=>void action(window.ivm.closeConsoleTab,tab);
  const detach=(tab:ConsoleWindowContext)=>void action(window.ivm.detachConsoleTab,tab);
  const activeId=state?.activeId;
  useEffect(()=>{
    const selected=strip.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    selected?.focus({preventScroll:true});
  },[activeId]);
  return <main className="console-native-window" data-console-shortcuts tabIndex={-1}>
    {error&&<p role="alert" className="error-text">{error}</p>}
    {!state?(!error&&<p role="status">Abrindo console…</p>):<>
      <div ref={strip} className="console-tab-strip" role="tablist" aria-label="Consoles ESXi"
        onWheel={e=>{if(Math.abs(e.deltaY)>Math.abs(e.deltaX)&&strip.current)strip.current.scrollLeft+=e.deltaY;}}>
        {state.tabs.map((tab,index)=>{
          const key=keyOf(tab),active=key===activeId,id='console-tab-'+encodeURIComponent(key);
          return <div key={key} className={'console-tab'+(active?' active':'')}
            onAuxClick={e=>{if(e.button===1){e.preventDefault();close(tab);}}}>
            <button type="button" id={id+'-tab'} role="tab" aria-selected={active} aria-controls={id} tabIndex={active?0:-1}
              title={tab.vmName} onClick={()=>select(tab)}
              onKeyDown={e=>{
                if(e.key==='Delete'){e.preventDefault();close(tab);return;}
                if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
                e.preventDefault();
                const n=state.tabs.length,next=e.key==='Home'?0:e.key==='End'?n-1:(index+(e.key==='ArrowLeft'?-1:1)+n)%n;
                const target=state.tabs[next];if(target){select(target);document.getElementById('console-tab-'+encodeURIComponent(keyOf(target))+'-tab')?.focus();}
              }}><VmIcon icon="console" size={15}/><span>{tab.vmName}</span></button>
            {!state.detached&&<VmIconButton icon="detach" label={'Separar aba '+tab.vmName} onClick={()=>detach(tab)}/>}
            <VmIconButton icon="close" label={'Fechar aba '+tab.vmName} onClick={()=>close(tab)}/>
          </div>;
        })}
      </div>
      {state.tabs.map(tab=>{const key=keyOf(tab);return <ConsolePane key={key} id={'console-tab-'+encodeURIComponent(key)} tab={tab} active={key===activeId}/>;})}
    </>}
  </main>;
}
