import { useCallback, useState } from 'react';
import type { SftpEntryDTO, SftpOpenDTO, SshProfileDTO } from '@ivm/shared';
import { SftpFileIcon } from './SftpFileIcon';
import { getSftpFilePresentation } from './sftp-file-presentation';
import { SftpFileManager } from './SftpFileManager';

interface Props {
  profile: SshProfileDTO; session: SftpOpenDTO;
  onClose(): void; onError(message:string|null):void; onNotice(message:string):void;
  onOpenFile(entry:SftpEntryDTO):void; onBusyChange(busy:boolean):void;
}
export function DockerFileBrowser({ profile,session,onClose,onError,onNotice,onOpenFile,onBusyChange }:Props) {
  const root = session.currentPath;
  const [path,setPath] = useState(root);
  const [cache,setCache] = useState<Record<string,SftpEntryDTO[]>>({});
  const [expanded,setExpanded] = useState(new Set([root]));
  const [navigation,setNavigation] = useState<{path:string;sequence:number}|null>(null);
  const [busy,setBusy] = useState(false);
  const reportBusy=useCallback((value:boolean)=>{setBusy(value);onBusyChange(value);},[onBusyChange]);
  const [visible,setVisible] = useState(true);
  const [width,setWidth] = useState(260);
  function navigate(target:string) {
    if(busy)return;
    setExpanded(prev=>new Set([...prev,target]));
    setNavigation(prev=>({path:target,sequence:(prev?.sequence??0)+1}));
  }
  function toggle(target:string) {
    if(busy)return;
    if(expanded.has(target))setExpanded(prev=>{const next=new Set(prev);next.delete(target);return next;});
    else navigate(target);
  }
  function children(parent:string,depth:number) {
    if(!expanded.has(parent))return null;
    const entries=cache[parent];
    if(!entries)return <div className="docker-tree-empty" style={{paddingLeft:12+depth*15}}>Aguardando listagem…</div>;
    return [...entries].sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory')||a.name.localeCompare(b.name,undefined,{numeric:true})).map(entry=>{
      const directory=entry.kind==='directory', presentation=getSftpFilePresentation(entry);
      return <div key={entry.path}>
        <div className={'docker-tree-row'+(path===entry.path?' selected':'')} style={{paddingLeft:depth*15}}>
          {directory?<button type="button" className="docker-tree-caret" aria-label={(expanded.has(entry.path)?'Recolher ':'Expandir ')+entry.name}
            aria-expanded={expanded.has(entry.path)} disabled={busy} onClick={()=>toggle(entry.path)}>{expanded.has(entry.path)?'▾':'▸'}</button>:<span className="docker-tree-caret"/>}
          <button type="button" className="docker-tree-name" title={entry.path} disabled={busy||(!directory&&entry.kind!=='file')}
            onClick={()=>directory?navigate(entry.path):onOpenFile(entry)}>
            <SftpFileIcon name={entry.name} kind={presentation.icon} className={'sftp-file-icon tone-'+presentation.tone}/><span>{entry.name}</span>
          </button>
        </div>{directory&&children(entry.path,depth+1)}
      </div>;
    });
  }
  return <div className="docker-file-browser">
    {visible&&<aside className="docker-file-tree" style={{width}} aria-label="Pastas e arquivos">
      <div className="docker-tree-head"><strong>Pastas e arquivos</strong><button type="button" title="Ocultar navegação lateral" aria-label="Ocultar navegação lateral" onClick={()=>setVisible(false)}>◀</button></div>
      <div className="docker-tree-scroll">
        <div className={'docker-tree-row'+(path===root?' selected':'')}>
          <button type="button" className="docker-tree-caret" disabled={busy} aria-expanded={expanded.has(root)} aria-label="Expandir ou recolher raiz" onClick={()=>toggle(root)}>{expanded.has(root)?'▾':'▸'}</button>
          <button type="button" className="docker-tree-name" disabled={busy} onClick={()=>navigate(root)}><SftpFileIcon kind="folder" className="sftp-file-icon tone-folder"/><span>{root}</span></button>
        </div>{children(root,1)}
      </div>
    </aside>}
    {visible?<div className="docker-tree-resizer" role="separator" aria-label="Largura da navegação" aria-orientation="vertical" aria-valuemin={160} aria-valuemax={460} aria-valuenow={width}
      tabIndex={0} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(w=>Math.max(160,Math.min(460,w+(e.key==='ArrowLeft'?-15:15))));}}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(Math.max(160,Math.min(460,e.clientX)));}}
      onPointerUp={e=>e.currentTarget.releasePointerCapture(e.pointerId)}/>
      :<button className="docker-tree-restore" type="button" title="Mostrar navegação lateral" aria-label="Mostrar navegação lateral" onClick={()=>setVisible(true)}>▶</button>}
    <SftpFileManager profile={profile} sessionId={session.id} initialPath={root} readOnly={session.readOnly}
      closeLabel="Fechar aba" onClose={onClose} onError={onError} onNotice={onNotice} onOpenFile={onOpenFile}
      onChanged={()=>undefined} onPathChange={setPath} navigationRequest={navigation}
      onBusyChange={reportBusy}
      onDirectoryLoaded={(directory,entries)=>{setCache(prev=>({...prev,[directory]:entries}));setExpanded(prev=>new Set([...prev,directory]));}}/>
  </div>;
}
