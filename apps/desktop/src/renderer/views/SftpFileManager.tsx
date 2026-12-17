import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { SftpEntryDTO, SftpProgressDTO, SftpTransferResultDTO, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog, ContextMenu, type MenuItem } from '../components';

interface Props {
  profile: SshProfileDTO;
  sessionId: string;
  initialPath: string;
  onClose: () => void;
  onError: (message: string | null) => void;
  onNotice: (message: string) => void;
  onOpenFile: (item: SftpEntryDTO) => void;
  onChanged: () => void;
  onPathChange: (path: string) => void;
  navigationRequest?: { path: string; sequence: number } | null;
}
type FileAction = 'mkdir' | 'rename' | null;
type SortKey = 'name' | 'kind' | 'size' | 'modifiedAt';
const joinRemote = (base: string, name: string) => `${base.replace(/\/+$/, '')}/${name}`;
const parentRemote = (path: string) => {
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  const parent = trimmed.slice(0, trimmed.lastIndexOf('/'));
  return parent || '/';
};
const normalizeRemoteInput = (current: string, value: string) => {
  const input = value.trim();
  if (!input) return current;
  if (input.startsWith('/')) return input.replace(/\/{2,}/g, '/');
  return joinRemote(current, input).replace(/\/{2,}/g, '/');
};
const formatSize = (value: number) => {
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value; let index = -1;
  do { size /= 1024; index += 1; } while (size >= 1024 && index < units.length - 1);
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[index]}`;
};
const formatDate = (value: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};
const iconFor = (item: SftpEntryDTO) => item.kind === 'directory' ? '📁' : item.kind === 'symlink' ? '↗' : item.kind === 'file' ? '📄' : '◇';
const typeLabel = (item: SftpEntryDTO) => item.kind === 'directory' ? 'Pasta' : item.kind === 'symlink' ? 'Link simbólico' : item.kind === 'file' ? 'Arquivo' : 'Outro';
const compare = (a: string | number, b: string | number) => typeof a === 'number' && typeof b === 'number'
  ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

export function SftpFileManager({ profile, sessionId, initialPath, onClose, onError, onNotice, onOpenFile, onChanged, onPathChange, navigationRequest = null }: Props) {
  const [path, setPath] = useState(initialPath);
  const [pathDraft, setPathDraft] = useState(initialPath);
  const [items, setItems] = useState<SftpEntryDTO[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [showHidden, setShowHidden] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; direction: 'asc' | 'desc' }>({ key: 'name', direction: 'asc' });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyMessage, setBusyMessage] = useState('');
  const [progress, setProgress] = useState<SftpProgressDTO | null>(null);
  const [action, setAction] = useState<FileAction>(null);
  const [actionName, setActionName] = useState('');
  const [deleteTargets, setDeleteTargets] = useState<SftpEntryDTO[]>([]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: SftpEntryDTO } | null>(null);
  const [status, setStatus] = useState('Conectado');
  const [dragActive, setDragActive] = useState(false);
  const lastNavigationSequence = useRef(0);
  const onPathChangeRef = useRef(onPathChange);
  onPathChangeRef.current = onPathChange;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reload = useCallback(async (target: string) => {
    setLoading(true); onErrorRef.current(null);
    try {
      const rows = await unwrap(window.ivm.listSftp({ sessionId, path: target }));
      setItems(rows); setPath(target); setPathDraft(target); setSelectedPaths([]); setAnchorPath(null); onPathChangeRef.current(target);
      setStatus(`${rows.length} itens nesta pasta`);
    } catch (e) {
      const message = errorMessage(e); setStatus('Falha ao listar diretório'); onErrorRef.current(message);
    } finally { setLoading(false); }
  }, [sessionId]);

  useEffect(() => { void reload(initialPath); }, [initialPath, reload]);
  useEffect(() => {
    if (navigationRequest && navigationRequest.sequence !== lastNavigationSequence.current) {
      lastNavigationSequence.current = navigationRequest.sequence;
      void reload(navigationRequest.path);
    }
  }, [navigationRequest, path, reload]);
  useEffect(() => {
    const unsubscribe = window.ivm.onSftpProgress((event) => {
      if (event.sessionId !== sessionId) return;
      setProgress(event);
      setBusyMessage(`${event.direction === 'upload' ? 'Enviando' : 'Baixando'} ${event.fileIndex}/${event.fileCount}: ${event.fileName}`);
    });
    const unsubscribeDrag = window.ivm.onSftpDragError((event) => {
      if (event.sessionId !== sessionId) return;
      setProgress(null);
      setStatus('Falha ao preparar transferência para o computador');
      onError(event.message);
    });
    const unsubscribeDragDone = window.ivm.onSftpDragDone((dragSessionId) => {
      if (dragSessionId !== sessionId) return;
      setProgress(null);
      setStatus('Arquivo(s) pronto(s) para copiar ao computador');
    });
    return () => { unsubscribe(); unsubscribeDrag(); unsubscribeDragDone(); };
  }, [sessionId, onError]);

  const visibleItems = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    const filtered = items.filter((item) => (showHidden || !item.name.startsWith('.')) && (!q || item.name.toLocaleLowerCase().includes(q)));
    return filtered.sort((a, b) => {
      const aFolder = a.kind === 'directory' ? 0 : 1;
      const bFolder = b.kind === 'directory' ? 0 : 1;
      if (aFolder !== bFolder) return aFolder - bFolder;
      const left = sort.key === 'kind' ? typeLabel(a) : sort.key === 'size' ? a.size : sort.key === 'modifiedAt' ? a.modifiedAt ?? '' : a.name;
      const right = sort.key === 'kind' ? typeLabel(b) : sort.key === 'size' ? b.size : sort.key === 'modifiedAt' ? b.modifiedAt ?? '' : b.name;
      return compare(left, right) * (sort.direction === 'asc' ? 1 : -1);
    });
  }, [items, filter, showHidden, sort]);
  const selectedItems = useMemo(() => items.filter((item) => selectedPaths.includes(item.path)), [items, selectedPaths]);
  const segments = useMemo(() => path.split('/').filter(Boolean), [path]);
  const canDownload = selectedItems.length > 0 && selectedItems.every((item) => item.kind === 'file');

  const perform = async (message: string, task: () => Promise<void>) => {
    setBusy(true); setProgress(null); setBusyMessage(message); setStatus(message); onError(null);
    try { await task(); }
    catch (e) { const text = errorMessage(e); setStatus('Operação não concluída'); onError(text); }
    finally { setBusy(false); setBusyMessage(''); setProgress(null); }
  };

  const navigate = (target: string) => { if (!busy && !loading) void reload(target); };
  const submitPath = (event: FormEvent) => {
    event.preventDefault();
    navigate(normalizeRemoteInput(path, pathDraft));
  };

  const selectRow = (event: ReactMouseEvent<HTMLTableRowElement>, item: SftpEntryDTO) => {
    if (event.shiftKey && anchorPath) {
      const from = visibleItems.findIndex((entry) => entry.path === anchorPath);
      const to = visibleItems.findIndex((entry) => entry.path === item.path);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to); const end = Math.max(from, to);
        setSelectedPaths(visibleItems.slice(start, end + 1).map((entry) => entry.path));
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedPaths((current) => current.includes(item.path) ? current.filter((value) => value !== item.path) : [...current, item.path]);
      setAnchorPath(item.path);
      return;
    }
    setSelectedPaths([item.path]); setAnchorPath(item.path);
  };

  const toggleSort = (key: SortKey) => setSort((current) => current.key === key
    ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
    : { key, direction: 'asc' });

  const upload = () => void perform('Enviando arquivos para o servidor…', async () => {
    const result = await unwrap(window.ivm.uploadSftp({ sessionId, path }));
    if (result.count) { onNotice(`${result.count} arquivo(s) enviado(s) para ${path}.`); await reload(path); onChanged(); }
    else setStatus('Envio cancelado ou nenhum arquivo selecionado.');
  });

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  };

  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (!files.length || busy || loading) return;
    void perform(`Enviando ${files.length} arquivo(s) por arrastar e soltar…`, async () => {
      const result = await unwrap(window.ivm.uploadSftpDropped({ sessionId, path, files }));
      if (result.count) {
        onNotice(`${result.count} arquivo(s) enviado(s) para ${path}.`);
        await reload(path);
        onChanged();
      } else setStatus('Envio cancelado.');
    });
  };

  const downloadOne = (item: SftpEntryDTO) => {
    if (item.kind !== 'file') return;
    void perform('Preparando download…', async () => {
      const result = await unwrap(window.ivm.downloadSftp({ sessionId, path: item.path }));
      if (result.count) { setStatus(`Download concluído: ${item.name}`); onNotice(`Download concluído: ${item.name}.`); }
      else setStatus('Download cancelado.');
    });
  };

  const openContextMenu = (event: ReactMouseEvent<HTMLTableRowElement>, item: SftpEntryDTO) => {
    event.preventDefault();
    if (!selectedPaths.includes(item.path)) { setSelectedPaths([item.path]); setAnchorPath(item.path); }
    setContextMenu({ x: event.clientX, y: event.clientY, item });
  };

  const download = () => {
    if (!canDownload) return;
    void perform(selectedItems.length === 1 ? 'Preparando download…' : `Baixando ${selectedItems.length} arquivos…`, async () => {
      let result: SftpTransferResultDTO;
      if (selectedItems.length === 1) {
        result = await unwrap(window.ivm.downloadSftp({ sessionId, path: selectedItems[0]!.path }));
      } else {
        result = await unwrap(window.ivm.downloadSftpMany({ sessionId, paths: selectedItems.map((item) => item.path) }));
      }
      if (result.count) { setStatus(`${result.count} arquivo(s) baixado(s)`); onNotice(`Download concluído: ${result.count} arquivo(s).`); }
      else setStatus('Download cancelado.');
    });
  };

  const submitAction = (event: FormEvent) => {
    event.preventDefault();
    if (!actionName.trim()) return;
    void perform(action === 'mkdir' ? 'Criando pasta…' : 'Renomeando item…', async () => {
      if (action === 'mkdir') {
        await unwrap(window.ivm.mkdirSftp({ sessionId, path, name: actionName.trim() }));
        onNotice(`Pasta "${actionName.trim()}" criada.`);
      } else if (action === 'rename' && selectedItems.length === 1) {
        await unwrap(window.ivm.renameSftp({ sessionId, path: selectedItems[0]!.path, newName: actionName.trim() }));
        onNotice(`Item renomeado para "${actionName.trim()}".`);
      }
      setAction(null); setActionName(''); await reload(path); onChanged();
    });
  };

  const confirmDelete = () => {
    if (deleteTargets.length === 0) return;
    const targets = [...deleteTargets]; setDeleteTargets([]);
    void perform(`Excluindo ${targets.length} item(ns)…`, async () => {
      let removed = 0;
      const failures: string[] = [];
      for (const item of targets) {
        try {
          await unwrap(window.ivm.deleteSftp({ sessionId, path: item.path, kind: item.kind === 'directory' ? 'directory' : 'file' }));
          removed += 1;
        } catch (error) {
          failures.push(`${item.name}: ${errorMessage(error)}`);
        }
      }
      // Atualiza a listagem mesmo quando uma pasta não vazia ou sem permissão falha.
      await reload(path);
      onChanged();
      if (failures.length) {
        const details = failures.slice(0, 4).join(' · ');
        throw new Error(`${removed} item(ns) removido(s); ${failures.length} falha(s): ${details}`);
      }
      onNotice(`${removed} item(ns) removido(s).`);
    });
  };

  const copySelectedPaths = () => void perform('Copiando caminho…', async () => {
    const value = selectedItems.map((item) => item.path).join('\n');
    await unwrap(window.ivm.writeClipboard(value));
    setStatus(`${selectedItems.length} caminho(s) copiado(s)`); onNotice('Caminho remoto copiado para a área de transferência.');
  });

  const handleRemoteDragStart = (event: ReactDragEvent<HTMLTableRowElement>, item: SftpEntryDTO) => {
    if (item.kind !== 'file') { event.preventDefault(); return; }
    const paths = selectedPaths.includes(item.path)
      ? selectedItems.filter((entry) => entry.kind === 'file').map((entry) => entry.path)
      : [item.path];
    if (!paths.length) { event.preventDefault(); return; }
    event.preventDefault();
    event.dataTransfer.effectAllowed = 'copy';
    setStatus(`Preparando ${paths.length} arquivo(s) para copiar ao computador…`);
    window.ivm.startSftpDrag({ sessionId, paths });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const tag = target.tagName.toLocaleLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
    if (typing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === 'a') {
      event.preventDefault(); setSelectedPaths(visibleItems.map((item) => item.path)); setAnchorPath(visibleItems[0]?.path ?? null);
    } else if (event.key === 'Delete' && selectedItems.length) {
      event.preventDefault(); setDeleteTargets(selectedItems);
    } else if (event.key === 'F2' && selectedItems.length === 1) {
      event.preventDefault(); setAction('rename'); setActionName(selectedItems[0]!.name);
    } else if (event.key === 'Escape') setSelectedPaths([]);
  };

  const sortIndicator = (key: SortKey) => sort.key === key ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : '';
  const selectedDescription = selectedItems.length === 0 ? 'Nenhum item selecionado'
    : selectedItems.length === 1 ? selectedItems[0]!.path : `${selectedItems.length} itens selecionados`;

  return (
    <section className={`sftp-manager${dragActive ? ' sftp-drag-active' : ''}`} aria-label={`Gerenciador de arquivos ${profile.name}`} tabIndex={0} onKeyDown={handleKeyDown} onDragOver={handleDragOver} onDragLeave={(event) => { const next = event.relatedTarget; if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragActive(false); }} onDrop={handleDrop}>
      {dragActive && <div className="sftp-drop-overlay" aria-live="polite"><div><strong>Solte para enviar ao servidor</strong><span>Os arquivos serão transferidos para {path}</span></div></div>}
      <header className="sftp-head">
        <div className="sftp-title">
          <span className="sftp-title-icon" aria-hidden>▤</span>
          <div><strong>Gerenciador de arquivos</strong><small>{profile.name} · {profile.username}@{profile.host}:{profile.port}</small></div>
        </div>
        <div className="sftp-head-actions"><span className="sftp-secure">● SFTP criptografado</span><button onClick={onClose} title="Fechar gerenciador">Fechar ×</button></div>
      </header>

      <div className="sftp-toolbar" role="toolbar" aria-label="Operações de arquivos">
        <button onClick={() => navigate(parentRemote(path))} disabled={loading || busy || path === '/'} title="Subir para a pasta anterior">↑ Subir</button>
        <button onClick={() => navigate(path)} disabled={loading || busy} title="Atualizar lista">↻ Atualizar</button>
        <span className="sftp-toolbar-separator" />
        <button className="primary" onClick={() => { setAction('mkdir'); setActionName(''); }} disabled={busy || loading}>＋ Nova pasta</button>
        <button onClick={upload} disabled={busy || loading} title="Selecionar arquivos ou arrastar arquivos do computador para esta janela">⇧ Enviar</button>
        <button onClick={download} disabled={!canDownload || busy} title="Baixar arquivo(s) selecionado(s)">⇩ Baixar{selectedItems.length > 1 ? ` (${selectedItems.length})` : ''}</button>
        <button onClick={() => { if (selectedItems.length === 1) { setAction('rename'); setActionName(selectedItems[0]!.name); } }} disabled={selectedItems.length !== 1 || busy}>✎ Renomear</button>
        <button className="danger" onClick={() => setDeleteTargets(selectedItems)} disabled={selectedItems.length === 0 || busy}>⌫ Excluir{selectedItems.length > 1 ? ` (${selectedItems.length})` : ''}</button>
        <button onClick={copySelectedPaths} disabled={selectedItems.length === 0 || busy} title="Copiar caminho remoto">⧉ Caminho</button>
        <span className="sftp-toolbar-spacer" />
        <label className="sftp-search"><span aria-hidden>⌕</span><input aria-label="Filtrar arquivos" placeholder="Filtrar nesta pasta" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
      </div>

      {progress && <div className="sftp-transfer-progress" role="status" aria-live="polite">
        <div className="sftp-transfer-copy"><strong>{progress.direction === 'upload' ? 'Enviando' : 'Baixando'} {progress.fileIndex}/{progress.fileCount}</strong><span>{progress.fileName}</span></div>
        <div className="sftp-progress-track"><span style={{ width: `${progress.totalBytes > 0 ? Math.min(100, (progress.transferredBytes / progress.totalBytes) * 100) : 100}%` }} /></div>
        <small>{formatSize(progress.transferredBytes)}{progress.totalBytes > 0 ? ` / ${formatSize(progress.totalBytes)} · ${Math.min(100, Math.floor((progress.transferredBytes / progress.totalBytes) * 100))}%` : ' transferidos'}</small>
      </div>}

      <div className="sftp-location-bar">
        <form className="sftp-path-form" onSubmit={submitPath}>
          <label htmlFor="sftp-remote-path">Localização</label>
          <input id="sftp-remote-path" aria-label="Caminho remoto" value={pathDraft} onChange={(e) => setPathDraft(e.target.value)} spellCheck={false} />
          <button type="submit" disabled={busy || loading}>Ir</button>
        </form>
        <label className="sftp-hidden-toggle"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Mostrar ocultos</label>
      </div>

      <nav className="sftp-breadcrumb" aria-label="Caminho remoto">
        <button onClick={() => navigate('/')}>Raiz</button>
        {segments.map((segment, index) => {
          const target = `/${segments.slice(0, index + 1).join('/')}`;
          return <span key={target} className="sftp-crumb"><span aria-hidden>›</span><button onClick={() => navigate(target)}>{segment}</button></span>;
        })}
      </nav>

      <div className="sftp-table-wrap" aria-busy={loading || busy}>
        <table className="sftp-table">
          <thead><tr>
            <th><button className="sftp-sort" onClick={() => toggleSort('name')}>Nome{sortIndicator('name')}</button></th>
            <th><button className="sftp-sort" onClick={() => toggleSort('kind')}>Tipo{sortIndicator('kind')}</button></th>
            <th className="right"><button className="sftp-sort" onClick={() => toggleSort('size')}>Tamanho{sortIndicator('size')}</button></th>
            <th><button className="sftp-sort" onClick={() => toggleSort('modifiedAt')}>Modificado{sortIndicator('modifiedAt')}</button></th>
            <th>Permissões</th>
          </tr></thead>
          <tbody>
            {visibleItems.map((item) => (
              <tr key={item.path} className={selectedPaths.includes(item.path) ? 'selected' : ''} aria-selected={selectedPaths.includes(item.path)}
                draggable={item.kind === 'file'} onDragStart={(event) => handleRemoteDragStart(event, item)}
                onClick={(event) => selectRow(event, item)}
                onDoubleClick={() => { if (item.kind === 'directory' || item.kind === 'symlink') navigate(item.path); else if (item.kind === 'file') onOpenFile(item); }}
                onContextMenu={(event) => openContextMenu(event, item)}>
                <td><span className="sftp-file-icon" aria-hidden>{iconFor(item)}</span><span className="sftp-file-name">{item.name}</span>{item.kind === 'symlink' && <small className="sftp-link-tag">link</small>}</td>
                <td>{typeLabel(item)}</td>
                <td className="right sftp-mono">{item.kind === 'directory' ? '—' : formatSize(item.size)}</td>
                <td>{formatDate(item.modifiedAt)}</td>
                <td className="sftp-mono">{item.permissions}</td>
              </tr>
            ))}
            {!loading && visibleItems.length === 0 && <tr><td colSpan={5} className="sftp-empty">{filter ? 'Nenhum item corresponde ao filtro.' : showHidden ? 'Esta pasta está vazia.' : 'Pasta vazia ou sem itens ocultos visíveis.'}</td></tr>}
          </tbody>
        </table>
        {loading && <div className="sftp-loading">Carregando diretório…</div>}
        {busy && <div className="sftp-loading">{busyMessage || 'Processando…'}</div>}
      </div>

      <div className="sftp-selection-info">
        <span>{selectedDescription}</span>
        {selectedItems.length > 0 && <span>{selectedItems.filter((item) => item.kind === 'file').length} arquivo(s) · {selectedItems.filter((item) => item.kind === 'directory').length} pasta(s)</span>}
        <span className="sftp-shortcuts">Ctrl+A selecionar · Shift selecionar intervalo · Arraste arquivos para enviar ou para copiar ao computador · F2 renomear · Delete excluir</span>
      </div>
      <footer className="sftp-statusbar"><span>{status}</span><span>{visibleItems.length} de {items.length} item(ns)</span><span>{profile.username}@{profile.host}</span></footer>

      {contextMenu && (() => {
        const item = contextMenu.item;
        const items: MenuItem[] = [
          { label: 'Abrir pasta', disabled: item.kind !== 'directory' && item.kind !== 'symlink', onClick: () => navigate(item.path) },
          { label: 'Abrir arquivo', disabled: item.kind !== 'file', onClick: () => onOpenFile(item) },
          { label: 'Baixar arquivo…', disabled: item.kind !== 'file', onClick: () => downloadOne(item) },
          { separator: true, label: '' },
          { label: 'Renomear…', onClick: () => { setSelectedPaths([item.path]); setAction('rename'); setActionName(item.name); } },
          { label: 'Copiar caminho remoto', onClick: () => { void perform('Copiando caminho…', async () => { await unwrap(window.ivm.writeClipboard(item.path)); onNotice('Caminho remoto copiado.'); }); } },
          { label: 'Excluir…', danger: true, onClick: () => setDeleteTargets(selectedPaths.includes(item.path) ? selectedItems : [item]) },
        ];
        return <ContextMenu x={contextMenu.x} y={contextMenu.y} items={items} onClose={() => setContextMenu(null)} />;
      })()}
      {action && (
        <div className="sftp-modal-backdrop">
          <form className="sftp-modal" role="dialog" aria-modal="true" aria-labelledby="sftp-action-title" onSubmit={submitAction}>
            <h3 id="sftp-action-title">{action === 'mkdir' ? 'Criar nova pasta' : 'Renomear item'}</h3>
            <p>{action === 'mkdir' ? `A nova pasta será criada em ${path}.` : `Novo nome para ${selectedItems[0]?.name ?? 'item'}.`}</p>
            <label>Nome<input autoFocus required maxLength={255} value={actionName} onChange={(e) => setActionName(e.target.value)} /></label>
            <div className="actions"><button type="button" onClick={() => setAction(null)}>Cancelar</button><button className="primary" type="submit" disabled={busy}>{action === 'mkdir' ? 'Criar pasta' : 'Renomear'}</button></div>
          </form>
        </div>
      )}
      {deleteTargets.length > 0 && <ConfirmDialog title={deleteTargets.length === 1 ? 'Excluir item remoto?' : `Excluir ${deleteTargets.length} itens remotos?`} confirmLabel="Excluir"
        summary={[[ 'Itens', deleteTargets.slice(0, 4).map((item) => item.name).join(', ') + (deleteTargets.length > 4 ? ` e mais ${deleteTargets.length - 4}` : '') ], [ 'Localização', path ], [ 'Pastas', 'As pastas precisam estar vazias.' ], [ 'Impacto', 'A exclusão ocorre imediatamente no servidor e não pode ser desfeita.' ]]}
        onCancel={() => setDeleteTargets([])} onConfirm={confirmDelete} />}
    </section>
  );
}
