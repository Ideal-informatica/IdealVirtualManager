import { useEffect, useRef, useState } from 'react';
import type { EsxiDatastore, EsxiDeploymentOptions, EsxiDeploymentResult, Network } from '@ivm/core';
import type { ConnectionDTO, EsxiDatastoreProgress, EsxiDatastoreRequest, EsxiPackageSelection, EsxiRecentImport } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { EsxiDeploymentDialog } from './EsxiDeploymentDialog';
import { EsxiTransferProgress } from './EsxiTransferProgress';

async function request<T>(req: EsxiDatastoreRequest): Promise<T> {
  if (!window.ivm.esxiDatastore) throw new Error('Atualize o aplicativo para importar máquinas virtuais.');
  return await unwrap(window.ivm.esxiDatastore(req)) as T;
}

interface Props {
  connection: ConnectionDTO;
  onChanged: () => Promise<void> | void;
}

/** Entry point in the ESXi server header, without opening a datastore window. */
export function EsxiLocalImport({ connection, onChanged }: Props) {
  const id = connection.id;
  const writable = connection.enabled && !connection.readOnly && connection.tlsStatus === 'trusted' && !!window.ivm.esxiDatastore;
  const active = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<'prepare'|'deploy'>('prepare');
  const [source, setSource] = useState<EsxiPackageSelection>();
  const [historyOpen,setHistoryOpen]=useState(false);
  const [history,setHistory]=useState<EsxiRecentImport[]>([]);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [historyError,setHistoryError]=useState('');
  const [stores, setStores] = useState<EsxiDatastore[]>([]);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [progress, setProgress] = useState<EsxiDatastoreProgress>();
  const [error, setError] = useState('');
  const [result, setResult] = useState<EsxiDeploymentResult>();
  const [deployToken,setDeployToken]=useState<string>();
  const [cancelling,setCancelling]=useState(false);
  const [cancelError,setCancelError]=useState('');
  useEffect(() => window.ivm.onEsxiDatastoreProgress?.(p => { if (active.current && p.connectionId === id) setProgress(p); }), [id]);
  function dismiss() { setSource(undefined); setError(''); setResult(undefined); button.current?.focus(); }
  async function run(task: () => Promise<void>) {
    if (active.current) return;
    active.current = true; setBusy(true); setError(''); setResult(undefined); setProgress(undefined);
    try { await task(); } catch(e) { setError(errorMessage(e)); } finally { active.current = false; setBusy(false); setProgress(undefined); }
  }
  async function showRecent() {
    if(!writable||historyLoading)return;
    setHistoryOpen(true);setHistoryLoading(true);setHistoryError('');
    try{setHistory(await request<EsxiRecentImport[]>({action:'recentLocal',connectionId:id}));}
    catch(e){setHistoryError(errorMessage(e));}
    finally{setHistoryLoading(false);}
  }
  async function removeRecent(recentId:string) {
    setHistoryLoading(true);setHistoryError('');
    try{setHistory(await request<EsxiRecentImport[]>({action:'removeRecent',connectionId:id,recentId}));}
    catch(e){setHistoryError(errorMessage(e));}
    finally{setHistoryLoading(false);}
  }
  function prepare(recentId?:string) {
    if (!writable || active.current) return;
    setStage('prepare');setHistoryOpen(false);
    void run(async () => {
      const info = await request<EsxiPackageSelection|null>(recentId?{action:'selectRecent',connectionId:id,recentId}:{ action:'selectLocal', connectionId:id });
      if (!info) return;
      const [list,nets] = await Promise.all([request<EsxiDatastore[]>({ action:'importStores', connectionId:id }),info.networks.length ? request<Network[]>({ action:'networks', connectionId:id }) : Promise.resolve([])]);
      setStores(list); setNetworks(nets); setSource(info);
    });
  }
  function deploy(options: EsxiDeploymentOptions) {
    if (!source || !writable || active.current) return;
    const token = source.token; setSource(undefined); setStage('deploy');setDeployToken(token);setCancelling(false);setCancelError('');
    void run(async () => {
      try{const response = await request<EsxiDeploymentResult>({ action:'deploy', connectionId:id, token, confirmed:true, options });
      setResult(response); await onChanged();}finally{setDeployToken(undefined);setCancelling(false);}
    });
  }
  async function cancelDeploy(){
    if(!deployToken||cancelling||progress?.finalizing)return;
    setCancelling(true);setCancelError('');
    try{await request<null>({action:'cancelDeploy',connectionId:id,token:deployToken});}
    catch(e){setCancelError(errorMessage(e));setCancelling(false);}
  }
  return <>
    <div className="esxi-import-actions"><button ref={button} className="primary esxi-import-button" disabled={!writable || busy || !!source||historyOpen} onClick={()=>void showRecent()} title={writable ? 'Importar OVA, OVF ou backup VMX do computador' : 'Requer conexão confiável e permissão de escrita'}>Importar OVA</button></div>
    {historyOpen&&<div className="ds-overlay"><section className="ds-deploy ds-recent-dialog" role="dialog" aria-modal="true" aria-label="Importações recentes" onKeyDown={e=>{if(e.key==='Escape'){setHistoryOpen(false);button.current?.focus();}}}>
      <header><h3>Importar máquina virtual</h3><button aria-label="Fechar recentes" onClick={()=>setHistoryOpen(false)}>×</button></header>
      {historyError&&<p role="alert" className="error-text">{historyError}</p>}
      {historyLoading?<p role="status">Consultando histórico…</p>:!history.length?<p className="muted">Nenhum arquivo no histórico.</p>:<ul className="ds-recent-list">
        {history.map(f=><li key={f.id}><button className="ds-recent-file" onClick={()=>prepare(f.id)} title={f.path}><strong>{f.name}</strong><small>{f.path}</small><small>{f.importedAt?'Importado em '+new Date(f.importedAt).toLocaleString('pt-BR'):'Selecionado em '+new Date(f.selectedAt).toLocaleString('pt-BR')}</small></button><button title="Remover apenas do histórico" aria-label={'Remover '+f.name+' do histórico'} onClick={()=>void removeRecent(f.id)}>×</button></li>)}
      </ul>}
      <footer><button onClick={()=>setHistoryOpen(false)}>Fechar</button><button className="primary" onClick={()=>prepare()} autoFocus>Selecionar arquivo…</button></footer>
    </section></div>}
    {source && <EsxiDeploymentDialog key={source.token} source={source} serverName={connection.name} stores={stores} networks={networks} locked={!writable || busy} onCancel={dismiss} onDeploy={deploy}/>}
    {(busy || error || result) && <div className="ds-overlay"><section className="ds-deploy" role="dialog" aria-modal="true" aria-label={busy ? 'Importação em andamento' : 'Resultado da importação'}>
      <header><h3>{busy ? stage === 'prepare' ? 'Preparando importação' : 'Importando máquina virtual' : error ? 'Não foi possível importar' : result?.cancelled?'Importação cancelada':'Importação concluída'}</h3>{!busy && <button onClick={dismiss} aria-label="Fechar resultado">×</button>}</header>
      {busy && <EsxiTransferProgress progress={progress} fallback={stage==='prepare'?'Selecionando e analisando arquivo…':'Aguardando o ESXi…'} cancel={cancelling} cancelError={cancelError} onCancel={deployToken?()=>void cancelDeploy():undefined}/>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {result && <div role="status"><strong>{result.message}</strong>{result.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>}
      {!busy && <footer><button onClick={dismiss}>Fechar</button></footer>}
    </section></div>}
  </>;
}
