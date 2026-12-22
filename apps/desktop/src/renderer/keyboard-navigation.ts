import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent } from 'react';

export function listIndex(key:string,index:number,length:number,pageSize=10):number|undefined {
  if(!length)return undefined;
  switch(key){
    case 'ArrowDown':return Math.min(length-1,index+1);
    case 'ArrowUp':return index<0?length-1:Math.max(0,index-1);
    case 'Home':return 0;
    case 'End':return length-1;
    case 'PageDown':return Math.min(length-1,Math.max(0,index)+pageSize);
    case 'PageUp':return Math.max(0,index-pageSize);
    default:return undefined;
  }
}

export function focusItem(element:HTMLElement|undefined) {
  if(!element)return;
  element.focus({preventScroll:true});
  element.scrollIntoView?.({block:'nearest',inline:'nearest'});
}
export function keyedItem(container:HTMLElement,attribute:string,key:string) {
  return Array.from(container.querySelectorAll<HTMLElement>('['+attribute+']')).find(e=>e.getAttribute(attribute)===key);
}

export function useScrollableTabs<T extends HTMLElement>() {
  const ref=useRef<T>(null);
  const [element,setElement]=useState<T|null>(null);
  const attach=useCallback((node:T|null)=>{ref.current=node;setElement(node);},[]);
  useEffect(()=>{
    if(!element)return;
    const wheel=(event:WheelEvent)=>{
      if(element.scrollWidth<=element.clientWidth||event.ctrlKey||event.metaKey)return;
      const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;
      if(!delta)return;
      event.preventDefault();
      element.scrollLeft+=delta*(event.deltaMode===1?16:event.deltaMode===2?element.clientWidth:1);
    };
    element.addEventListener('wheel',wheel,{passive:false});
    return()=>element.removeEventListener('wheel',wheel);
  },[element]);
  return {ref:attach,current:ref};
}

export function tabStripKey(event:ReactKeyEvent<HTMLElement>) {
  if(event.ctrlKey||event.metaKey||event.altKey)return;
  const tabs=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')).filter(b=>!b.disabled);
  const focused=tabs.indexOf(event.target as HTMLButtonElement);
  if(focused<0&&event.target!==event.currentTarget)return;
  let next:number|undefined;
  if(event.key==='ArrowLeft')next=focused<=0?tabs.length-1:focused-1;
  else if(event.key==='ArrowRight')next=(focused+1)%tabs.length;
  else if(event.key==='Home')next=0;
  else if(event.key==='End')next=tabs.length-1;
  if(next===undefined||!tabs[next])return;
  event.preventDefault();
  tabs[next]!.click();
  focusItem(tabs[next]);
}

// For navigation groups and inventory tables that do not have a specialized key handler.
// Do not intercept text inputs, terminal, editor, native selects or widget-specific events.
export function installWorkspaceKeyboardNavigation() {
  const handler=(event:KeyboardEvent)=>{
    if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    const target=event.target;
    if(!(target instanceof HTMLElement)||target.closest('input,textarea,select,[contenteditable=true],.xterm,.ace_editor,[role=menu],.sftp-manager,.ssh-remote-list,.docker-tree-scroll'))return;
    const group=target.closest<HTMLElement>('nav,[role=tree],[role=tablist],table,.docker-machine-list,.docker-pages,.docker-network-list,.docker-machine-tabs');
    if(!group)return;
    let selector='button:not(:disabled),a[href]';
    if(group.matches('table'))selector='tbody tr';
    if(group.matches('[role=tablist]'))selector='[role=tab]:not(:disabled)';
    if(group.matches('.ssh-tree'))selector='.ssh-server-select:not(:disabled)';
    if(group.matches('.tree'))selector='.node-name,.vm-link,.caret';
    const candidates=Array.from(group.querySelectorAll<HTMLElement>(selector)).filter(e=>!e.closest('[hidden]')&&e.getClientRects().length>0);
    const focused=candidates.findIndex(e=>e===target||e.contains(target));
    if(focused<0)return;
    const key=event.key==='ArrowLeft'?'ArrowUp':event.key==='ArrowRight'?'ArrowDown':event.key;
    const next=listIndex(key,focused,candidates.length);
    if(next===undefined)return;
    const item=candidates[next];
    if(!item)return;
    event.preventDefault();
    if(item.matches('tr')&&!item.hasAttribute('tabindex'))item.tabIndex=-1;
    focusItem(item);
    if(group.matches('.ssh-tree'))item.click();
  };
  document.addEventListener('keydown',handler);
  return()=>document.removeEventListener('keydown',handler);
}
