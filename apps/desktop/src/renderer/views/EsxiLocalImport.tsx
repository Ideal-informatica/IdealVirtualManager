import { useEffect, useRef, useState } from 'react';
import type { EsxiDatastore, EsxiDeploymentOptions, EsxiDeploymentResult, Network } from '@ivm/core';
import type { ConnectionDTO, EsxiDatastoreProgress, EsxiDatastoreRequest, EsxiPackageSelection } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { datastoreBytes, EsxiDeploymentDialog } from './EsxiDeploymentDialog';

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
  const [stores, setStores] = useState<EsxiDatastore[]>([]);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [progress, setProgress] = useState<EsxiDatastoreProgress>();
  const [error, setError] = useState('');
  const [result, setResult] = useState<EsxiDeploymentResult>();
  useEffect(() => window.ivm.onEsxiDatastoreProgress?.(p => { if (active.current && p.connectionId === id) setProgress(p); }), [id]);
  function dismiss() { setSource(undefined); setError(''); setResult(undefined); button.current?.focus(); }
  async function run(task: () => Promise<void>) {
    if (active.current) return;
    active.current = true; setBusy(true); setError(''); setResult(undefined); setProgress(undefined);
    try { await task(); } catch(e) { setError(errorMessage(e)); } finally { active.current = false; setBusy(false); setProgress(undefined); }
  }
  function prepare() {
    if (!writable || active.current) return;
    setStage('prepare');
    void run(async () => {
      const info = await request<EsxiPackageSelection|null>({ action:'selectLocal', connectionId:id });
      if (!info) return;
      const list = await request<EsxiDatastore[]>({ action:'stores', connectionId:id });
      const nets = info.networks.length ? await request<Network[]>({ action:'networks', connectionId:id }) : [];
      setStores(list); setNetworks(nets); setSource(info);
    });
  }
  function deploy(options: EsxiDeploymentOptions) {
    if (!source || !writable || active.current) return;
    const token = source.token; setSource(undefined); setStage('deploy');
    void run(async () => {
      const response = await request<EsxiDeploymentResult>({ action:'deploy', connectionId:id, token, confirmed:true, options });
      setResult(response); await onChanged();
    });
  }
  return <>
    <button ref={button} className="primary esxi-import-button" disabled={!writable || busy || !!source} onClick={prepare} title={writable ? 'Importar OVA, OVF ou backup VMX do computador' : 'Requer conexão confiável e permissão de escrita'}>Importar OVA</button>
    {source && <EsxiDeploymentDialog key={source.token} source={source} serverName={connection.name} stores={stores} networks={networks} locked={!writable || busy} onCancel={dismiss} onDeploy={deploy}/>}
    {(busy || error || result) && <div className="ds-overlay"><section className="ds-deploy" role="dialog" aria-modal="true" aria-label={busy ? 'Importação em andamento' : 'Resultado da importação'}>
      <header><h3>{busy ? stage === 'prepare' ? 'Preparando importação' : 'Importando máquina virtual' : error ? 'Não foi possível importar' : 'Importação concluída'}</h3>{!busy && <button onClick={dismiss} aria-label="Fechar resultado">×</button>}</header>
      {busy && <div className="ds-progress" role="status"><strong>{progress?.phase ?? (stage === 'prepare' ? 'Selecionando e analisando arquivo…' : 'Aguardando o ESXi…')}</strong>{progress && <><span>{progress.item}</span><progress {...(progress.total !== null && progress.total > 0 ? {max:progress.total,value:progress.transferred} : {})}/><small>{datastoreBytes(progress.transferred)}{progress.total !== null ? ' / ' + datastoreBytes(progress.total) : ''}</small></>}</div>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {result && <div role="status"><strong>{result.message}</strong>{result.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>}
      {!busy && <footer><button onClick={dismiss}>Fechar</button></footer>}
    </section></div>}
  </>;
}
