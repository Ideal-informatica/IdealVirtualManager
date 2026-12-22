import { useEffect, useRef, useState } from 'react';
import type { SshProfileDTO } from '@ivm/shared';

export function DockerServerCatalog({ profiles, selectedIds, close, save, onServers }: {
  profiles: SshProfileDTO[];
  selectedIds: string[];
  close: () => void;
  save: (ids: string[]) => void;
  onServers: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(() => new Set(selectedIds));
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const dirty = selected.size !== selectedIds.length || selectedIds.some(id => !selected.has(id));
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const visible = profiles.filter(profile => [profile.name, profile.host, profile.username, String(profile.port)]
    .some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
    .sort((a, b) => Number(selectedIds.includes(b.id)) - Number(selectedIds.includes(a.id)) || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  function toggle(id: string) {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setError('');
  }
  function register() {
    if (dirty && !window.confirm('Sair sem salvar as alterações da lista Docker?')) return;
    close();
    onServers();
  }
  return <dialog className="docker-form docker-server-catalog" ref={dialog} aria-labelledby="docker-server-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      try { save(profiles.filter(profile => selected.has(profile.id)).map(profile => profile.id)); }
      catch { setError('Não foi possível salvar a lista Docker neste computador. Tente novamente.'); }
    }}>
      <header><h2 id="docker-server-title">Servidores Docker</h2><span className="docker-catalog-count" role="status">{selected.size} selecionado(s)</span></header>
      <p>Marque somente os servidores que deseja gerenciar no Docker. As conexões SSH originais permanecem intactas.</p>
      <input type="search" aria-label="Buscar conexões SSH" placeholder="Buscar por nome, IP ou usuário" value={query}
        onChange={event => setQuery(event.target.value)} />
      <div className="docker-catalog-list" aria-label="Conexões disponíveis">
        {visible.map(profile => <label key={profile.id} className="docker-catalog-row" data-selected={selected.has(profile.id)}>
          <input type="checkbox" checked={selected.has(profile.id)} onChange={() => toggle(profile.id)}
            aria-label={'Incluir ' + profile.name + ' (' + profile.host + ') no Docker'} />
          <span className="docker-catalog-server">
            <strong>{profile.name}</strong><small>{profile.username}@{profile.host}:{profile.port}</small>
          </span>
          <small className="docker-catalog-trust" data-trusted={profile.hostKeyStatus === 'trusted'}>
            {profile.hostKeyStatus === 'trusted' ? 'Chave confiável' : 'Confirmar chave SSH'}
          </small>
        </label>)}
        {!visible.length && <p className="docker-catalog-empty">{profiles.length ? 'Nenhuma conexão encontrada.' : 'Nenhuma conexão SSH cadastrada.'}</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="docker-catalog-register" onClick={register}>Cadastrar conexão SSH</button>
        <button type="button" onClick={close}>Cancelar</button>
        <button type="submit">Salvar lista</button>
      </footer>
    </form>
  </dialog>;
}
