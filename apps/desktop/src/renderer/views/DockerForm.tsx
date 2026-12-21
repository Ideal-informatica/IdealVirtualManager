import { useEffect, useRef, useState } from 'react';
import type { DockerRequest, DockerResult, DockerSpec } from '@ivm/shared';
import { errorMessage } from '../api';

const titles = {
  create: 'Criar container', edit: 'Editar container', remove: 'Remover container',
  compose: 'Projeto Compose', stack: 'Stack Swarm', pull: 'Baixar imagem',
  volume: 'Criar volume', network: 'Criar rede',
};
export type DockerFormTarget = { type: keyof typeof titles; id?: string; name?: string };

export function DockerForm({ target, server, profileId, send, close }: {
  target: DockerFormTarget; server: string; profileId: string;
  send: (input: DockerRequest) => Promise<DockerResult>; close: (message?: string) => void;
}) {
  const { type, id, name } = target;
  const project = type === 'compose' || type === 'stack';
  const editing = type === 'edit' || !!(project && name);
  const [spec, set] = useState<DockerSpec>({
    name: name ?? '', image: '', network: '', restart: 'unless-stopped', ports: '', volumes: '', env: '',
    ...(project ? { kind: type, yaml: 'version: "3.8"\nservices:\n  web:\n    image: nginx:alpine\n    ports:\n      - "8080:80"\n' } : {}),
  });
  const [loading, load] = useState(editing);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [dirty, mark] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const change = (patch: Partial<DockerSpec>) => { set(prev => ({ ...prev, ...patch })); mark(true); };
  const dismiss = () => { if (!busy && (!dirty || window.confirm('Descartar as alterações?'))) close(); };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!editing) return;
    let alive = true;
    void send({ profileId, action: project ? 'readProject' : 'readContainer', id,
      spec: { name: name ?? '', kind: type === 'stack' ? 'stack' : 'compose' } })
      .then(response => {
        if (!alive) return;
        const next = JSON.parse(response.logs) as DockerSpec;
        if (!next.revision) throw new Error('Configuração indisponível.');
        set(next); load(false);
      }).catch(e => { if (alive) fail(errorMessage(e)); });
    return () => { alive = false; };
  }, [editing, id, name, profileId, project, send, type]);

  async function submit() {
    if (busy || loading) return;
    const action = type === 'compose' || type === 'stack' ? 'deploy' : type;
    const detail = type === 'edit' && spec.managed ? '\nO container será recriado. O anterior ficará parado como backup. Os volumes continuam compartilhados.'
      : project ? '\nO YAML pode iniciar serviços, alterar dados e publicar portas. Aplique apenas conteúdo confiável.'
      : type === 'remove' ? '\nO conteúdo da camada gravável será perdido. Volumes serão mantidos.' : '';
    if (!window.confirm(titles[type] + ' “' + spec.name + '” em ' + server + '?' + detail)) return;
    wait(true); fail('');
    try {
      const result = await send({ profileId, id, action, spec });
      const { backup } = JSON.parse(result.logs || '{}') as { backup?: string };
      close(backup ? 'Anterior preservado como ' + backup : 'Solicitação concluída · ' + spec.name);
    } catch (e) { fail(errorMessage(e)); wait(false); }
  }

  const full = type === 'create' || (type === 'edit' && spec.managed);
  return <dialog ref={dialog} className="docker-form" aria-label={titles[type]} onCancel={e => { e.preventDefault(); dismiss(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <header><h2>{titles[type]}</h2><small>{server}</small></header>
      {error && <div role="alert">{error}</div>}
      {loading ? !error && <p>Consultando configuração…</p> :
        <fieldset disabled={busy}>
          <label>{type === 'pull' ? 'Imagem e tag' : 'Nome'}
            <input required readOnly={type === 'remove' || (project && editing)} value={spec.name}
              placeholder={type === 'pull' ? 'nginx:alpine' : 'minha-aplicacao'} onChange={e => change({ name: e.target.value })} /></label>
          {type === 'remove' && <p>Remover o container parado mantém os volumes. A camada gravável será descartada.</p>}
          {(full || type === 'edit') && <>
            <label>Imagem<input required readOnly={!full} placeholder="nginx:alpine" value={spec.image ?? ''} onChange={e => change({ image: e.target.value })} /></label>
            <label>Reinício automático<select value={spec.restart} onChange={e => change({ restart: e.target.value })}>
              <option value="no">Nunca</option><option value="unless-stopped">Até parar manualmente</option>
              <option value="always">Sempre</option><option value="on-failure">Em caso de falha</option>
              {spec.restart?.includes(':') && <option value={spec.restart}>{spec.restart}</option>}
            </select></label>
            {!full && <p>Container externo. Você pode alterar o nome e o reinício sem recriá-lo.</p>}
          </>}
          {full && <>
            <label>Rede existente<input placeholder="bridge" value={spec.network} onChange={e => change({ network: e.target.value })} /></label>
            <label>Portas · uma por linha<textarea placeholder="127.0.0.1:8080:80" value={spec.ports} onChange={e => change({ ports: e.target.value })} /></label>
            <label>Volumes nomeados<textarea placeholder="dados:/var/lib/app" value={spec.volumes} onChange={e => change({ volumes: e.target.value })} /></label>
            <label className="docker-wide">Variáveis de ambiente<textarea spellCheck={false} placeholder="TZ=America/Sao_Paulo" value={spec.env} onChange={e => change({ env: e.target.value })} /></label>
            <p>Sem IP, a porta será publicada em todas as interfaces. Os volumes nomeados podem ser criados pelo Docker.</p>
          </>}
          {project && <label className="docker-wide">Definição YAML<textarea className="docker-yaml" required spellCheck={false}
            value={spec.yaml} onChange={e => change({ yaml: e.target.value })} /></label>}
          {(full || project) && <p>O servidor guarda a configuração em ~/.ivm-docker com acesso privado, incluindo valores em texto simples. Evite inserir segredos.</p>}
        </fieldset>}
      <footer><button type="button" disabled={busy} onClick={dismiss}>Cancelar</button>
        <button type="submit" disabled={loading || busy || (editing && !dirty)}>{busy ? 'Aplicando…' : project ? 'Validar e implantar' : editing ? 'Salvar alterações' : titles[type]}</button>
      </footer>
    </form>
  </dialog>;
}
