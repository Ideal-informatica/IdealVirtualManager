import { useEffect, useRef, useState } from 'react';
import type { DockerRequest, DockerResult } from '@ivm/shared';
import { errorMessage } from '../api';

export interface NetworkTarget { id: string; name: string; kind: 'container' | 'service' }
interface Network { id: string; name: string; driver: string; scope: string; attached: boolean; allowed: boolean }
interface NetworkState { networks: Network[]; revision: string }

export function DockerNetworks({ profileId, server, target, send, close, onChanged }: {
  profileId: string; server: string; target: NetworkTarget;
  send: (request: DockerRequest) => Promise<DockerResult>; close: () => void; onChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<NetworkState>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const changed = useRef(false);
  useEffect(() => {
    const element = dialog.current!; element.showModal(); return () => element.close();
  }, []);
  useEffect(() => {
    let alive = true;
    void send({ profileId, id: target.id, action: 'readNetworks', spec: { name: target.name, networkTarget: target.kind } })
      .then(result => { if (alive) setData(JSON.parse(result.logs) as NetworkState); })
      .catch(e => { if (alive) setError(errorMessage(e)); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [profileId, target, send, revision]);
  async function alter(row: Network) {
    if (!data || busy || !row.allowed) return;
    const label = row.attached ? 'Desconectar' : 'Conectar';
    if (!window.confirm(label + ' ' + target.name + ' da rede ' + row.name + ' em ' + server + '?' +
      (target.kind === 'service' ? '\nO Swarm pode substituir as tarefas do serviço.' : row.attached ? '\nA conectividade do container pode ser interrompida.' : '') +
      '\nSe este recurso for gerenciado por Compose/Stack, atualize também o YAML para preservar a alteração após nova implantação.')) return;
    setBusy(true); setError('');
    try {
      await send({ profileId, id: target.id, action: row.attached ? 'disconnectNetwork' : 'connectNetwork',
        spec: { name: target.name, networkTarget: target.kind, networkId: row.id, revision: data.revision } });
      changed.current = true;
    } catch (e) { setError(errorMessage(e)); }
    finally { refresh(n => n + 1); }
  }
  function dismiss() { if (!busy) { close(); if (changed.current) onChanged(); } }
  return <dialog className="docker-form docker-resource-dialog" ref={dialog} aria-label={'Redes de ' + target.name} onCancel={e => { e.preventDefault(); dismiss(); }}>
    <section><header><h2>Redes · {target.name}</h2><small>{server}</small></header>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Consultando redes…</p>}
      <div className="docker-network-list">
        {data?.networks.map(row => <div key={row.id} className="docker-network-row">
          <span><strong>{row.name}</strong><small>{row.driver} · {row.scope}</small></span>
          <span className={row.attached ? 'docker-network-connected' : ''}>{row.attached ? 'Conectado' : 'Desconectado'}</span>
          <button disabled={busy || !row.allowed} onClick={() => void alter(row)}>{row.attached ? 'Desconectar' : 'Conectar'}</button>
        </div>)}
      </div>
      <footer><button disabled={busy} onClick={() => { setBusy(true); setError(''); refresh(n => n + 1); }}>Atualizar</button><button disabled={busy} onClick={dismiss}>Fechar</button></footer>
    </section>
  </dialog>;
}
