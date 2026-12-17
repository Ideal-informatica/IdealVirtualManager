import { useCallback, useEffect, useState } from 'react';
import type { SftpEntryDTO, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';

interface Props {
  profile: SshProfileDTO;
  sessionId: string;
  initialPath: string;
  onOpenFile: (entry: SftpEntryDTO) => void;
  onPathChange: (path: string) => void;
  onError: (message: string | null) => void;
}

const parentPath = (path: string) => {
  const value = path.replace(/\/+$/, '');
  if (!value || value === '/') return '/';
  const index = value.lastIndexOf('/');
  return index <= 0 ? '/' : value.slice(0, index);
};

/** Lista compacta de diretório no estilo do navegador de sessões do MobaXterm.
 * Não abre janelas do sistema operacional: navegação e abertura permanecem no app.
 */
export function SftpSidebarList({ profile, sessionId, initialPath, onOpenFile, onPathChange, onError }: Props) {
  const [path, setPath] = useState(initialPath || '/');
  const [items, setItems] = useState<SftpEntryDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const load = useCallback(async (target: string) => {
    setLoading(true);
    try {
      const rows = await unwrap(window.ivm.listSftp({ sessionId, path: target }));
      rows.sort((a, b) => {
        const folderOrder = (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1);
        return folderOrder || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
      setItems(rows);
      setPath(target);
      onPathChange(target);
      onError(null);
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [sessionId, onPathChange, onError]);

  useEffect(() => { void load(initialPath || '/'); }, [load, initialPath]);

  const visible = items.filter((item) => (showHidden || !item.name.startsWith('.'))
    && item.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));

  const activate = (item: SftpEntryDTO) => {
    setSelectedPath(item.path);
    if (item.kind === 'directory' || item.kind === 'symlink') void load(item.path);
    else onOpenFile(item);
  };

  return (
    <aside className="ssh-remote-sidebar" aria-label={`Arquivos de ${profile.name}`}>
      <header className="ssh-remote-head">
        <div><span className="ssh-eyebrow">SFTP · {profile.host}</span><strong>Arquivos do servidor</strong></div>
        <button type="button" title="Atualizar lista" aria-label="Atualizar arquivos" onClick={() => void load(path)} disabled={loading}>↻</button>
      </header>
      <div className="ssh-remote-path">
        <button type="button" onClick={() => void load(parentPath(path))} disabled={loading || path === '/'} title="Pasta anterior">↑</button>
        <span title={path}>{path}</span>
        <button type="button" onClick={() => void load('/')} disabled={loading} title="Ir para raiz">⌂</button>
      </div>
      <div className="ssh-remote-filter">
        <input aria-label="Filtrar arquivos do servidor" placeholder="Filtrar arquivos…" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      <label className="ssh-remote-hidden"><input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} /> Mostrar ocultos</label>
      <div className="ssh-remote-list" aria-busy={loading}>
        {loading ? <p className="ssh-remote-empty">Carregando diretório…</p> : visible.length === 0 ? <p className="ssh-remote-empty">{items.length ? 'Nenhum arquivo corresponde ao filtro.' : 'Diretório vazio.'}</p> : visible.map((item) => (
          <button type="button" key={item.path} className={`ssh-remote-item ${item.kind}${selectedPath === item.path ? ' selected' : ''}`} onClick={() => setSelectedPath(item.path)} onDoubleClick={() => activate(item)} title={item.kind === 'directory' ? `Abrir pasta ${item.name}` : `Abrir ${item.name}`}>
            <span className="ssh-remote-icon" aria-hidden>{item.kind === 'directory' ? '▰' : item.kind === 'symlink' ? '↗' : '▤'}</span>
            <span className="ssh-remote-name">{item.name}</span>
            {item.kind === 'directory' && <span className="ssh-remote-chevron">›</span>}
          </button>
        ))}
      </div>
      <footer className="ssh-remote-footer"><span>{visible.length} item(ns)</span><span title={path}>{path}</span></footer>
    </aside>
  );
}
