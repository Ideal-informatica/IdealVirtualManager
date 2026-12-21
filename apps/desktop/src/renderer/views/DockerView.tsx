import { DockerForm, type DockerFormTarget } from './DockerForm';
import { useEffect, useRef, useState } from 'react';
import type { DockerAction, DockerList, DockerRequest, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import './docker.css';

type Page = DockerList | 'compose';
const sections: Record<Page, [string, string[]]> = {
  containers: ['Containers', ['Nome', 'Imagem', 'Estado', 'Portas', 'Origem']],
  compose: ['Compose', ['Projeto', 'Container', 'Imagem', 'Estado', 'Portas']],
  services: ['Serviços Swarm', ['Serviço', 'Imagem', 'Modo', 'Réplicas', 'Portas']],
  stacks: ['Stacks', ['Stack', 'Serviços']],
  images: ['Imagens', ['Repositório', 'Tag', 'ID', 'Tamanho', 'Criada']],
  volumes: ['Volumes', ['Volume', 'Driver', 'Escopo']],
  networks: ['Redes', ['Rede', 'Driver', 'Escopo', 'ID']],
};
const additions: Partial<Record<Page, [DockerFormTarget['type'], string]>> = {
  containers: ['create', 'Criar container'], compose: ['compose', 'Novo projeto'], stacks: ['stack', 'Nova stack'],
  images: ['pull', 'Baixar imagem'], volumes: ['volume', 'Criar volume'], networks: ['network', 'Criar rede'],
};
const verbs = { start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar' };

async function request(input: DockerRequest) {
  if (!window.ivm.docker) throw new Error('Atualize o aplicativo para acessar o Docker.');
  return unwrap(window.ivm.docker(input));
}

export function DockerView({ refresh, onServers, onNotice }: {
  refresh: number; onServers: () => void; onNotice: (message: string) => void;
}) {
  const [profiles, setProfiles] = useState<SshProfileDTO[]>([]);
  const [profileId, select] = useState('');
  const [page, changePage] = useState<Page>('containers');
  const [form, openForm] = useState<DockerFormTarget | null>(null);
  const add = additions[page];
  const [rows, setRows] = useState<string[][]>([]);
  const [query, filter] = useState('');
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, fail] = useState('');
  const [logs, showLogs] = useState<{ name: string; text: string } | null>(null);
  const [revision, reload] = useState(0);
  const [scale, setScale] = useState<{ row: string[]; value: string } | null>(null);
  const alive = useRef(false);
  const server = profiles.find(p => p.id === profileId);
  const container = page === 'containers' || page === 'compose';
  const service = page === 'services';

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void unwrap(window.ivm.listSshProfiles()).then(list => {
      if (!cancelled) setProfiles(list);
    }).catch(e => { if (!cancelled) fail(errorMessage(e)); });
    return () => { cancelled = true; alive.current = false; };
  }, []);

  useEffect(() => {
    if (!server || server.hostKeyStatus !== 'trusted' ) return;
    let cancelled = false;
    setScale(null); setBusy(true); fail(''); setRows([]);
    void request({ profileId, action: page === 'compose' ? 'containers' : page }).then(result => {
      if (!cancelled) setRows(result.rows);
    }).catch(e => { if (!cancelled) fail(errorMessage(e)); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [profileId, server, page, refresh, revision]);

  function navigate(next: Page, project = '') {
    setScale(null); changePage(next); filter(''); setGroup(project); showLogs(null); fail('');
    if (next !== page) setRows([]);
  }

  async function operate(row: string[], action: DockerAction | 'logs' | 'scale') {
    if (!server || acting || busy) return;
    const [id, name] = row;
    if (!id || !name) return;
    let replicas: number | undefined;
    const target = name + ' em ' + server.name + ' (' + server.host + ')';
    if (action === 'scale') {
      if (!scale) return;
      const value = scale.value;
      if (!/^\d{1,4}$/.test(value) || Number(value) > 1000) { fail('Informe de 0 a 1000 réplicas.'); return; }
      replicas = Number(value);
      if (!window.confirm('Alterar ' + target + ' para ' + replicas + ' réplicas?' + (replicas === 0 ? '\nTodas as tarefas serão interrompidas.' : ''))) return;
    } else if (action !== 'logs' && !window.confirm(verbs[action] + ' ' + target + '?')) return;
    setScale(null); setActing(true); showLogs(null); fail('');
    try {
      const result = await request({ profileId, id, action: action === 'logs' && service ? 'serviceLogs' : action, replicas });
      if (!alive.current) return;
      if (action === 'logs') showLogs({ name, text: result.logs || 'Sem registros.' });
      else { reload(n => n + 1); onNotice(action === 'scale' ? 'Alteração de réplicas solicitada para ' + target : 'Operação concluída em ' + target); }
    } catch (e) { if (alive.current) fail(errorMessage(e)); }
    finally { if (alive.current) setActing(false); }
  }

  const projects = Array.from(new Set(rows.map(r => r[6]).filter((s): s is string => !!s))).sort();
  const visible = rows.filter(r => (page !== 'compose' || (r[6] && (!group || r[6] === group))) &&
    r.some(field => field.toLowerCase().includes(query.trim().toLowerCase())));
  const locked = busy || acting;
  return <section className="docker-panel" aria-label="Gerenciador Docker">
    <header><h2>Docker</h2>
      <select aria-label="Servidor Docker" value={profileId} disabled={acting} onChange={e => {
        select(e.target.value); setRows([]); setBusy(false); navigate('containers');
      }}>
        <option value="">Selecionar servidor SSH</option>
        {profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {p.username}@{p.host}:{p.port}</option>)}
      </select>
      <button onClick={onServers}>Gerenciar servidores</button>
    </header>
    <div className="docker-pages">
      {(Object.keys(sections) as Page[]).map(k => <button key={k} disabled={acting} aria-pressed={page === k}
        onClick={() => navigate(k)}>{sections[k][0]}</button>)}
    </div>
    {error && <div role="alert">{error}</div>}
    {!server ? <p>Escolha um perfil SSH para consultar o Docker. Para cadastrar um servidor, use “Gerenciar servidores”.</p>
      : server.hostKeyStatus !== 'trusted' ? <p>Confirme a chave SSH em Servidores antes de conectar.</p>
      : <>
        {form && <DockerForm target={form} server={server.name + ' · ' + server.host} profileId={profileId} send={request}
          close={message => { openForm(null); if (message) { onNotice(message); reload(n => n + 1); } }} />}
        <div className="docker-filter">
          {add && <button className="docker-add" disabled={locked} onClick={() => openForm({ type: add[0] })}>＋ {add[1]}</button>}
          <input type="search" placeholder="Filtrar por nome, imagem ou ID" aria-label="Filtrar Docker" value={query} onChange={e => filter(e.target.value)} />
          {page === 'compose' && <select value={group} aria-label="Projeto Compose" onChange={e => setGroup(e.target.value)}>
            <option value="">Todos os projetos</option>{projects.map(p => <option key={p}>{p}</option>)}
          </select>}
          <span role="status">{acting ? 'Executando…' : busy ? 'Consultando…' : visible.length + ' de ' + rows.length}</span>
          <button disabled={locked} onClick={() => reload(n => n + 1)}>Recarregar</button>
        </div>
        {scale && <form className="docker-filter" onSubmit={e => { e.preventDefault(); void operate(scale.row, 'scale'); }}>
          <label>Réplicas de {scale.row[1]} <input type="number" required min={0} max={1000} value={scale.value}
            onChange={e => setScale({ ...scale, value: e.target.value })} /></label>
          <button disabled={locked}>Aplicar</button>
          <button type="button" onClick={() => setScale(null)}>Cancelar</button>
        </form>}
        {logs && <div className="docker-logs"><button onClick={() => showLogs(null)}>Fechar logs</button>
          <strong>{logs.name} · últimas 150 linhas</strong><pre>{logs.text}</pre></div>}
        {!locked && !error && !visible.length && <p>Nenhum item encontrado.</p>}
        {!!visible.length && <div className="docker-table"><table>
          <thead><tr>{sections[page][1].map(h => <th key={h}>{h}</th>)}
            {(container || service || page === 'stacks') && <th>Ações</th>}</tr></thead>
          <tbody>{visible.map((r, i) => {
            const [id, name, image, state, status, ports, project, swarm] = r;
            const cells = page === 'compose' ? [project, name, image, status, ports]
              : container ? [name, image, status, ports, swarm ? 'Swarm · ' + swarm : project || 'Individual']
              : service ? r.slice(1) : r;
            return <tr key={i}>
              {cells.map((cell, j) => <td key={j} title={container && cell === name ? id : cell}>
                {container && cell === status && <i data-state={state} />}{cell || '—'}</td>)}
              {container && <td><div className="docker-actions">
                <button disabled={locked} onClick={() => void operate(r, 'logs')}>Logs</button>
                {!swarm && !project && <button disabled={locked} onClick={() => openForm({ type: 'edit', id, name })}>Editar</button>}
                {!swarm && project && <button disabled={locked} onClick={() => openForm({ type: 'compose', name: project })}>Editar YAML</button>}
                {!swarm && !project && (state === 'created' || state === 'exited') &&
                  <button disabled={locked} onClick={() => openForm({ type: 'remove', id, name })}>Remover</button>}
                {swarm ? <button disabled={locked} onClick={() => { navigate('services'); filter(swarm); }}>Ver serviço</button>
                  : (state === 'running' ? (['stop','restart'] as const) : (['exited','created'].includes(state ?? '') ? ['start'] as const : []))
                    .map(a => <button key={a} disabled={locked} onClick={() => void operate(r, a)}>{verbs[a]}</button>)}
              </div></td>}
              {service && <td><div className="docker-actions">
                <button disabled={locked} onClick={() => void operate(r, 'logs')}>Logs</button>
                {state === 'replicated' && <button disabled={locked} onClick={() => setScale({ row: r, value: status?.split('/')[1] ?? '' })}>Escalar</button>}
              </div></td>}
              {page === 'stacks' && <td><button disabled={locked} onClick={() => openForm({ type: 'stack', name: id })}>Editar YAML</button> <button disabled={locked} onClick={() => { navigate('services'); filter(id + '_'); }}>Ver serviços</button></td>}
            </tr>;
          })}</tbody>
        </table></div>}
      </>}
  </section>;
}
