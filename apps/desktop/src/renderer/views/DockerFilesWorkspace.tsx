import { useEffect, useRef, useState } from 'react';
import type { SftpEntryDTO, SftpOpenDTO, SshProfileDTO } from '@ivm/shared';
import { unwrap, errorMessage } from '../api';
import { SftpFileManager } from './SftpFileManager';

export function DockerFilesWorkspace({ server, target, close, onNotice }: {
  server: SshProfileDTO; target: {id:string;name:string}; close:()=>void; onNotice:(message:string)=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [session,setSession]=useState<SftpOpenDTO>();
  const [error,fail]=useState<string|null>(null);
  useEffect(()=>{
    const el=dialog.current!; el.showModal(); return ()=>el.close();
  },[]);
  useEffect(()=>{
    let active=true; let sessionId:string|undefined;
    void unwrap(window.ivm.openSftp({profileId:server.id,containerId:target.id})).then(s=>{
      sessionId=s.id;
      if(active)setSession(s);
      else void unwrap(window.ivm.closeSftp(s.id)).catch(()=>undefined);
    }).catch(e=>{if(active)fail(errorMessage(e));});
    return ()=>{active=false;if(sessionId)void unwrap(window.ivm.closeSftp(sessionId)).catch(()=>undefined);};
  },[server.id,target.id]);
  async function open(entry:SftpEntryDTO){
    if(!session)return;
    try {
      const result=await unwrap(window.ivm.openSftpFile({sessionId:session.id,path:entry.path}));
      if(result.opened&&!result.editor)onNotice('Arquivo aberto em uma cópia local.');
    } catch(e){fail(errorMessage(e));}
  }
  return <dialog ref={dialog} className="docker-form docker-files-dialog" aria-label={'Arquivos de '+target.name}
    onCancel={e=>{e.preventDefault();close();}}>
    <header><h2>{target.name} · Arquivos</h2><small>{server.name}</small><button onClick={close}>Fechar janela</button></header>
    {error&&<p role="alert">{error}<button onClick={()=>fail(null)}>Fechar aviso</button></p>}
    {!session&&!error&&<p role="status">Abrindo sistema de arquivos do container…</p>}
    {session&&<SftpFileManager profile={{...server,name:target.name}} sessionId={session.id} initialPath="/"
      onClose={close} onError={fail} onNotice={onNotice} onOpenFile={entry=>void open(entry)} onChanged={()=>undefined} onPathChange={()=>undefined}/>}
  </dialog>;
}
