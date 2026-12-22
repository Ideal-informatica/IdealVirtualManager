import { useScrollableTabs, tabStripKey } from '../keyboard-navigation';
import { useEffect, useRef, useState } from 'react';
import type { DockerFilesApi, DockerFilesTabRequest } from '@ivm/shared';
import './docker.css';
import { DockerFilesWorkspace, type DockerFilesPaneHandle } from './DockerFilesWorkspace';

type Tab = DockerFilesTabRequest & { key: string; origin: string };
const originOf = ({server,target}: DockerFilesTabRequest) => JSON.stringify([server.id,target.kind,target.id]);
const kindLabel = { container: 'Container', image: 'Imagem', volume: 'Volume', service: 'Serviço' };

export function DockerFilesWindow({ api }: { api: DockerFilesApi }) {
  const tabStrip=useScrollableTabs<HTMLDivElement>();
  const [tabs,setTabs] = useState<Tab[]>([]);
  const [received,setReceived] = useState(false);
  const [active,setActive] = useState('');
  const [notice,setNotice] = useState('');
  const [sources,setSources] = useState<Record<string,string>>({});
  const tabsRef = useRef<Tab[]>([]);
  const handles = useRef(new Map<string,DockerFilesPaneHandle>());
  const closing = useRef(new Set<string>());
  const next = useRef(0);
  const update = (value:Tab[]) => { tabsRef.current=value;setTabs(value); };
  const open = (request:DockerFilesTabRequest, duplicate=false) => {
    setReceived(true);
    const origin=originOf(request);
    const existing=tabsRef.current.find(t=>t.origin===origin && !closing.current.has(t.key));
    if(existing&&!duplicate){setActive(existing.key);return;}
    if(tabsRef.current.length>=32){setNotice('Feche uma aba antes de abrir outra.');return;}
    const key=String(++next.current);
    update([...tabsRef.current,{...request,key,origin}]);setActive(key);
  };
  useEffect(()=>{document.title='Arquivos Docker • Ideal Virtual Manager';},[]);
  useEffect(()=>api.subscribe(request=>open(request)),[api]);
  useEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>setNotice(''),4500);
    return()=>window.clearTimeout(timer);
  },[notice]);
  useEffect(()=>{tabStrip.current.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});},[active,tabStrip.current]);
  const selected=tabs.find(t=>t.key===active);
  async function close(key:string) {
    if(closing.current.has(key))return;
    const handle=handles.current.get(key);
    if(!handle)return;
    closing.current.add(key);
    try {
      if(!await handle.close()){setActive(key);return;}
      const current=tabsRef.current;
      const index=current.findIndex(t=>t.key===key);
      const remaining=current.filter(t=>t.key!==key);
      update(remaining);
      setSources(prev=>{const next={...prev};delete next[key];return next;});
      setActive(a=>a===key?(remaining[Math.min(index,remaining.length-1)]?.key??''):a);
    } finally {closing.current.delete(key);}
  }
  return <main className="docker-files-window ssh-workspace" onKeyDown={e=>{
    if(!(e.ctrlKey||e.metaKey)||!selected)return;
    if(e.key==='Tab'){e.preventDefault();setActive(tabs[(tabs.indexOf(selected)+(e.shiftKey?-1:1)+tabs.length)%tabs.length]!.key);}
    else if(e.key.toLowerCase()==='w'){e.preventDefault();void close(selected.key);}
  }}>
    <div className="docker-files-tabbar">
      <div ref={tabStrip.ref} role="tablist" aria-label="Origens Docker abertas" onKeyDown={tabStripKey}>
        {tabs.map(tab=><div key={tab.key} className={'docker-files-tab'+(tab.key===active?' active':'')}
          onMouseDown={e=>{if(e.button===1)e.preventDefault();}} onAuxClick={e=>{if(e.button===1){e.preventDefault();void close(tab.key);}}}>
          <button type="button" role="tab" aria-label={kindLabel[tab.target.kind]+' '+tab.target.name+' · '+tab.server.name} id={'docker-tab-'+tab.key} aria-selected={tab.key===active} aria-controls={'docker-pane-'+tab.key}
            title={kindLabel[tab.target.kind]+' · '+tab.target.name+' · '+tab.server.name+' · '+(sources[tab.key]??'')} onClick={()=>setActive(tab.key)}>
            <span>{tab.target.kind==='volume'?'▣':tab.target.kind==='image'?'▧':'▤'}</span> {tab.target.name}<small>{tab.server.name} · {sources[tab.key] || kindLabel[tab.target.kind]}</small>
          </button><button type="button" title="Fechar aba" aria-label={'Fechar aba '+tab.target.name} onClick={()=>void close(tab.key)}>×</button>
        </div>)}
      </div>
      <button type="button" title="Abrir outra origem da máquina selecionada" aria-label="Nova aba da origem atual" disabled={!selected}
        onClick={()=>selected&&open(selected,true)}>＋</button>
    </div>
    {notice&&<div className="docker-files-notice" role="status">{notice}</div>}
    {!tabs.length&&<div className="docker-files-empty" role="status">{received?'Selecione Arquivos em um container, imagem ou volume na janela principal.':'Abrindo origem de arquivos Docker…'}</div>}
    {tabs.map(tab=><div key={tab.key} id={'docker-pane-'+tab.key} role="tabpanel" aria-labelledby={'docker-tab-'+tab.key} hidden={tab.key!==active} className="docker-files-panel">
      <DockerFilesWorkspace server={tab.server} target={tab.target} onNotice={setNotice} close={()=>void close(tab.key)}
        onSourceChange={label=>setSources(prev=>prev[tab.key]===label?prev:{...prev,[tab.key]:label})}
        ref={handle=>{if(handle)handles.current.set(tab.key,handle);else handles.current.delete(tab.key);}}/>
    </div>)}
  </main>;
}
