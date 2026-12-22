import { focusItem, keyedItem, listIndex } from '../keyboard-navigation';
import { useCallback, useEffect, useMemo, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { SftpEntryDTO, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { isMovableSftpEntry } from './sftp-drag-state';
import { SftpFileIcon } from './SftpFileIcon';
import { getSftpFilePresentation } from './sftp-file-presentation';
import { useSftpDragPreparation } from './useSftpDragPreparation';
import { useSftpPointerDrag } from './useSftpPointerDrag';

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

/** Navegador SFTP lateral: a linha inteira é a origem do arraste para SFTP ou Windows. */
export function SftpSidebarList({ profile, sessionId, initialPath, onOpenFile, onPathChange, onError }: Props) {
  const [path, setPath] = useState(initialPath || '/');
  const [items, setItems] = useState<SftpEntryDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [status, setStatus] = useState('Conectado');
  const { isPrepared: isDragPrepared, isPreparing: isDragPreparing, prepare: prepareDrag } = useSftpDragPreparation(sessionId, onError);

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
      setSelectedPaths([]);
      setAnchorPath(null);
      onPathChange(target);
      onError(null);
      setStatus(`${rows.length} item(ns)`);
    } catch (error) {
      onError(errorMessage(error));
      setStatus('Falha ao listar diretório');
    } finally {
      setLoading(false);
    }
  }, [sessionId, onPathChange, onError]);

  useEffect(() => window.ivm.onEditorSaved?.((id, file) => {
    if (id === sessionId && (file.slice(0, file.lastIndexOf('/')) || '/') === path) void load(path);
  }), [sessionId, path, load]);
  useEffect(() => { void load(initialPath || '/'); }, [load, initialPath]);
  useEffect(() => {
    const unsubscribeError = window.ivm.onSftpDragError((event) => {
      if (event.sessionId !== sessionId) return;
      setStatus('Falha ao iniciar cópia para o computador');
      onError(event.message);
    });
    const unsubscribeDone = window.ivm.onSftpDragDone((dragSessionId) => {
      if (dragSessionId === sessionId) setStatus('Arraste concluído.');
    });
    return () => { unsubscribeError(); unsubscribeDone(); };
  }, [sessionId, onError]);

  const visible = useMemo(() => items.filter((item) => (showHidden || !item.name.startsWith('.'))
    && item.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())), [items, showHidden, filter]);
  const selectedItems = useMemo(() => items.filter((item) => selectedPaths.includes(item.path)), [items, selectedPaths]);

  const activate = (item: SftpEntryDTO) => {
    setSelectedPaths([item.path]);
    setAnchorPath(item.path);
    if (item.kind === 'directory' || item.kind === 'symlink') void load(item.path);
    else onOpenFile(item);
  };

  const selectItem = (event: ReactMouseEvent<HTMLButtonElement>, item: SftpEntryDTO) => {
    if (event.shiftKey && anchorPath) {
      const from = visible.findIndex((entry) => entry.path === anchorPath);
      const to = visible.findIndex((entry) => entry.path === item.path);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to);
        const end = Math.max(from, to);
        const nextPaths = visible.slice(start, end + 1).map((entry) => entry.path);
        setSelectedPaths(nextPaths);
        return;
      }
    }
    let nextPaths: string[];
    if (event.ctrlKey || event.metaKey) {
      nextPaths = selectedPaths.includes(item.path)
        ? selectedPaths.filter((value) => value !== item.path) : [...selectedPaths, item.path];
      setSelectedPaths(nextPaths);
      setAnchorPath(item.path);
    } else {
      nextPaths = [item.path];
      setSelectedPaths(nextPaths);
      setAnchorPath(item.path);
    }
  };

  const dragPathsForItem = (item: SftpEntryDTO) => selectedPaths.includes(item.path)
    ? selectedItems.filter(isMovableSftpEntry).map((entry) => entry.path)
    : [item.path];

  const moveRemoteItems = async (paths: string[], destination: string) => {
    try {
      const result = await unwrap(window.ivm.moveSftp({ sessionId, paths, destinationPath: destination }));
      setStatus(`${result.count} item(ns) movido(s) para ${destination}.`);
      await load(path);
    } catch (error) {
      onError(errorMessage(error));
      setStatus('Falha ao mover itens no servidor');
      await load(path);
    }
  };

  const pointerDrag = useSftpPointerDrag({
    isPrepared: isDragPrepared,
    prepare: prepareDrag,
    onMove: (paths, destination) => { void moveRemoteItems(paths, destination); },
    onExternalStart: (paths) => window.ivm.startSftpDrag({ sessionId, paths }),
    onStatus: setStatus,
  });

  const acceptDrop = async (event: ReactDragEvent<HTMLElement>, destination: string) => {
    event.preventDefault();
    event.stopPropagation();
    setDropTargetPath(null);
    const files = Array.from(event.dataTransfer.files);
    if (!files.length || loading) return;
    try {
      const result = await unwrap(window.ivm.uploadSftpDropped({ sessionId, path: destination, files }));
      setStatus(`${result.count} arquivo(s) enviado(s) para ${destination}.`);
      await load(path);
    } catch (error) {
      onError(errorMessage(error));
      setStatus('Falha ao enviar arquivos');
    }
  };

  const handleDragOver = (event: ReactDragEvent<HTMLElement>, destination: string, onlyDirectory = false) => {
    if (loading || !event.dataTransfer.types.includes('Files')) return;
    if (onlyDirectory) event.stopPropagation();
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropTargetPath(destination);
  };

  const leaveDropTarget = (event: ReactDragEvent<HTMLElement>, destination: string) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      setDropTargetPath((current) => current === destination ? null : current);
    }
  };

  return (
    <aside className="ssh-remote-sidebar" aria-label={`Arquivos de ${profile.name}`}>
      <div className="ssh-remote-path">
        <button type="button" onClick={() => void load(parentPath(path))} disabled={loading || path === '/'} title="Pasta anterior">↑</button>
        <span title={path}>{path}</span>
        <button type="button" onClick={() => void load(path)} disabled={loading} title="Atualizar lista" aria-label="Atualizar arquivos">↻</button>
        <button type="button" onClick={() => void load('/')} disabled={loading} title="Ir para raiz">⌂</button>
      </div>
      <div className="ssh-remote-filter">
        <input aria-label="Filtrar arquivos do servidor" placeholder="Filtrar arquivos…" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      <label className="ssh-remote-hidden"><input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} /> Mostrar ocultos</label>
      <div className={`ssh-remote-list${dropTargetPath === path || pointerDrag.visual?.destinationPath === path ? ' drop-target' : ''}`} data-sftp-drop-path={path} aria-busy={loading} tabIndex={0} onKeyDown={e=>{
          if(loading||e.ctrlKey||e.metaKey||e.altKey)return;
          const element=e.target as HTMLElement;
          const current=element.closest('[data-file-key]')?.getAttribute('data-file-key')??selectedPaths.at(-1);
          const index=visible.findIndex(item=>item.path===current);
          const next=listIndex(e.key,index,visible.length);
          if(next!==undefined){e.preventDefault();const path=visible[next]!.path;setSelectedPaths([path]);setAnchorPath(path);focusItem(keyedItem(e.currentTarget,'data-file-key',path));return;}
          if(e.key==='ArrowLeft'||e.key==='Backspace'){e.preventDefault();e.currentTarget.focus();if(path!=='/')void load(parentPath(path));return;}
          const item=visible[index];
          if(item&&(e.key==='Enter'||(e.key==='ArrowRight'&&(item.kind==='directory'||item.kind==='symlink')))){e.preventDefault();e.currentTarget.focus();activate(item);}
        }}
        onDragOver={(event) => handleDragOver(event, path)} onDragLeave={(event) => leaveDropTarget(event, path)} onDrop={(event) => void acceptDrop(event, path)}>
        {loading ? <p className="ssh-remote-empty">Carregando diretório…</p> : visible.length === 0 ? <p className="ssh-remote-empty">{items.length ? 'Nenhum arquivo corresponde ao filtro.' : 'Diretório vazio.'}</p> : visible.map((item) => {
          const presentation = getSftpFilePresentation(item);
          const dragPaths = dragPathsForItem(item);
          return (
            <button type="button" key={item.path} data-file-key={item.path}
              className={`ssh-remote-item ${item.kind}${selectedPaths.includes(item.path) ? ' selected' : ''}${dropTargetPath === item.path || pointerDrag.visual?.destinationPath === item.path ? ' drop-target' : ''}${isDragPreparing(dragPaths) ? ' drag-preparing' : ''}`}
              data-sftp-drop-path={item.kind === 'directory' ? item.path : undefined} data-sftp-no-drop={item.kind !== 'directory' ? 'true' : undefined} data-sftp-draggable={isMovableSftpEntry(item) ? 'true' : undefined}
              onPointerDown={(event) => {
                if (isMovableSftpEntry(item)) {
                  if (!selectedPaths.includes(item.path) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                    setSelectedPaths([item.path]); setAnchorPath(item.path);
                  }
                  pointerDrag.onPointerDown(event, dragPaths, item.name);
                }
              }} onPointerMove={pointerDrag.onPointerMove} onPointerUp={pointerDrag.onPointerUp} onPointerCancel={pointerDrag.onPointerCancel}
              onDragOver={(event) => { if (item.kind === 'directory') handleDragOver(event, item.path, true); else event.stopPropagation(); }} onDragLeave={(event) => leaveDropTarget(event, item.path)}
              onDrop={(event) => { event.stopPropagation(); if (item.kind === 'directory') void acceptDrop(event, item.path); }}
              onClick={(event) => { if (pointerDrag.consumeSuppressedClick()) { event.preventDefault(); return; } selectItem(event, item); }} onDoubleClick={() => activate(item)}
              title={isMovableSftpEntry(item) ? `Arraste para mover no servidor ou copiar para o computador: ${item.name}` : `Abrir ${item.name}`}>
              <SftpFileIcon name={item.name} kind={presentation.icon} className={`ssh-remote-icon tone-${presentation.tone}`} size={21} />
              <span className="ssh-remote-name">{item.name}</span>
              {isDragPreparing(dragPaths) && <span className="ssh-remote-preparing" aria-label="Preparando arraste">…</span>}
              {item.kind === 'directory' && <span className="ssh-remote-chevron">›</span>}
            </button>
          );
        })}
      </div>
      {pointerDrag.visual && <div className="sftp-pointer-drag-ghost sidebar-pointer-drag-ghost" style={{ left: pointerDrag.visual.x, top: pointerDrag.visual.y }} aria-hidden="true">
        <SftpFileIcon kind="file" className="sftp-pointer-drag-icon" size={22} /><strong>{pointerDrag.visual.label}</strong>
        {pointerDrag.visual.paths.length > 1 && <small>+{pointerDrag.visual.paths.length - 1} item(ns)</small>}
        {pointerDrag.visual.preparing && <small>Preparando cópia…</small>}
      </div>}
      <footer className="ssh-remote-footer"><span>{status}</span><span title={path}>{path}</span></footer>
    </aside>
  );
}
