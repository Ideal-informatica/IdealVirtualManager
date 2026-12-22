import { useEffect, useRef, useState } from 'react';
import type { DockerRequest, DockerResult } from '@ivm/shared';
import { errorMessage } from '../api';

export interface BackupTarget { id?: string; name: string; host: boolean; service?: boolean }
interface BackupResult { path?: string; sha256?: string; size?: number; canceled?: boolean; retainedRemote?: string }
export function DockerBackup({ profileId, target, server, close, send }: {
  profileId: string; target: BackupTarget; server: string; close: () => void;
  send: (request: DockerRequest) => Promise<DockerResult>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [backupMode,setBackupMode]=useState<'configuration'|'data'>('configuration');
  const [destinationType,setDestination] = useState<'local'|'remote'>('local');
  const [destination,setPath] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [result,setResult] = useState<BackupResult>();
  useEffect(() => { const el=dialog.current!; el.showModal(); return () => el.close(); }, []);
  async function backup() {
    if (busy) return;
    if (destinationType==='remote' && !destination.trim().startsWith('/')) { setError('Informe uma pasta absoluta existente no servidor.'); return; }
    if (!window.confirm('Gerar backup de '+target.name+' em '+server+'?\nO arquivo pode conter credenciais e dados privados. Não é criptografado. Reserve espaço suficiente no servidor.\n'+
      (target.host?'Faça a operação em manutenção. O Docker deve estar parado; a cópia não é uma imagem de disco.':(target.service?(backupMode==='data'?'Escale o serviço para zero e pare outros containers que utilizam os dados. Somente Swarm de nó único.':'Backup somente da configuração, sem volumes, imagem ou conteúdo de secrets/configs.'):'O container e outros containers que compartilham seus dados devem estar parados.')))) return;
    setBusy(true); setError(''); setResult(undefined);
    try {
      const response=await send({ profileId,action:target.host?'backupHost':target.service?'backupService':'backupContainer',id:target.id,
        spec:{name:target.name,...(target.service?{backupMode}:{}),destinationType,destination:destinationType==='remote'?destination.trim():undefined} });
      const data=JSON.parse(response.logs) as BackupResult;
      if(!data.canceled) setResult(data);
    } catch(e){setError(errorMessage(e));} finally {setBusy(false);}
  }
  return <dialog className="docker-form docker-resource-dialog" ref={dialog} aria-label={'Backup de '+target.name} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <section><header><h2>{target.host?'Backup do servidor':target.service?'Backup do serviço Swarm':'Backup do container'} · {target.name}</h2><small>{server}</small></header>
      {target.host?<p>Cópia dos sistemas de arquivos locais do Linux, incluindo dados persistentes. Exige root e Docker parado. Não inclui imagem de disco, partições, bootloader, sistemas voláteis ou montagens remotas.</p>
        :target.service?<p>Configuração: serviço e redes, sem dados persistentes. Dados e imagem: apenas serviço replicado escalado para zero em Swarm de nó único, com volumes locais e bind mounts suportados. Não inclui camadas efêmeras das tarefas, conteúdo de secrets/configs ou dados de outros nós.</p>
        :<p>Inclui imagem com camada gravável, configuração, redes e arquivos dos volumes locais e bind mounts suportados. Pare o container antes de iniciar. Não remove dados existentes.</p>}
      {target.service && <label>Tipo de backup<select disabled={busy} value={backupMode} onChange={e=>setBackupMode(e.target.value as 'configuration'|'data')}>
        <option value="configuration">Configuração do serviço</option><option value="data">Configuração, imagem e dados locais</option>
      </select></label>}
      <label>Destino<select disabled={busy} value={destinationType} onChange={e=>setDestination(e.target.value as 'local'|'remote')}>
        <option value="local">Computador local (escolher arquivo)</option><option value="remote">Servidor remoto</option></select></label>
      {destinationType==='remote' && <label>Pasta remota existente<input disabled={busy} value={destination} onChange={e=>setPath(e.target.value)} placeholder="/root/backups" /></label>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Gerando, verificando e transferindo backup… Não feche o aplicativo. A operação pode levar bastante tempo.</p>}
      {result && <div className="docker-backup-result"><strong>Backup verificado</strong><p>{result.path}</p><small>SHA256: {result.sha256}</small>
        <p>{((result.size??0)/1024/1024).toFixed(1)} MiB</p>{result.retainedRemote && <p>Cópia remota preservada: {result.retainedRemote}</p>}</div>}
      <footer><button disabled={busy} onClick={close}>Fechar</button><button className="docker-add" disabled={busy} onClick={()=>void backup()}>Gerar backup</button></footer>
    </section>
  </dialog>;
}
