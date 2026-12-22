import { focusItem, keyedItem, listIndex } from '../keyboard-navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { SftpEntryDTO, SftpProgressDTO, SftpTransferResultDTO, SshProfileDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog, ContextMenu, type MenuItem } from '../components';
import { isMovableSftpEntry } from './sftp-drag-state';
import { SftpFileIcon } from './SftpFileIcon';
import { getSftpFilePresentation, isPreviewImage } from './sftp-file-presentation';
import { useSftpDragPreparation } from './useSftpDragPreparation';
import { useSftpPointerDrag } from './useSftpPointerDrag';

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
  readOnly?: boolean;
  closeLabel?: string;
  onDirectoryLoaded?: (path: string, entries: SftpEntryDTO[]) => void;
  onBusyChange?: (busy: boolean) => void;
  navigationRequest?: { path: string; sequence: number } | null;
}
type FileAction = 'mkdir' | 'rename' | null;
type SortKey = 'name' | 'kind' | 'size' | 'modifiedAt';
type ColumnKey = 'name' | 'kind' | 'size' | 'modifiedAt' | 'permissions';
type ColumnWidths = Record<ColumnKey, number>;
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
const typeLabel = (item: SftpEntryDTO) => item.kind === 'directory' ? 'Pasta' : item.kind === 'symlink' ? 'Link simbólico' : item.kind === 'file' ? 'Arquivo' : 'Outro';
const compare = (a: string | number, b: string | number) => typeof a === 'number' && typeof b === 'number'
  ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

export function SftpFileManager({ profile, sessionId, initialPath, onClose, onError, onNotice, onOpenFile, onChanged, onPathChange, navigationRequest = null, readOnly = false, closeLabel = 'Terminal SSH', onDirectoryLoaded, onBusyChange }: Props) {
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
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'thumbnails'>('list');
  const [itemSize, setItemSize] = useState(2);
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>({ name: 360, kind: 135, size: 110, modifiedAt: 190, permissions: 105 });
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  const previewRequestedRef = useRef(new Set<string>());
  const resizeRef = useRef<{ key: ColumnKey; startX: number; startWidth: number } | null>(null);
  const { isPrepared: isDragPrepared, isPreparing: isDragPreparing, prepare: prepareDrag } = useSftpDragPreparation(sessionId, onError);
  const lastNavigationSequence = useRef(0);
  const onPathChangeRef = useRef(onPathChange);
  onPathChangeRef.current = onPathChange;
  const onDirectoryLoadedRef = useRef(onDirectoryLoaded);
  onDirectoryLoadedRef.current = onDirectoryLoaded;
  useEffect(() => { onBusyChange?.(busy || loading); }, [busy, loading, onBusyChange]);
  const loadSequence = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reload = useCallback(async (target: string) => {
    const sequence = ++loadSequence.current;
    setLoading(true); onErrorRef.current(null);
    try {
      const rows = await unwrap(window.ivm.listSftp({ sessionId, path: target }));
      if (sequence !== loadSequence.current) return;
      setItems(rows); setPath(target); setPathDraft(target); setSelectedPaths([]); setAnchorPath(null);
      setImagePreviews({}); previewRequestedRef.current.clear(); onPathChangeRef.current(target); onDirectoryLoadedRef.current?.(target, rows);
      setStatus(`${rows.length} itens nesta pasta`);
    } catch (e) {
      if (sequence !== loadSequence.current) return;
      const message = errorMessage(e); setStatus('Falha ao listar diretório'); onErrorRef.current(message);
    } finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [sessionId]);

  useEffect(() => window.ivm.onEditorSaved?.((id, file) => {
    if (id === sessionId && (file.slice(0, file.lastIndexOf('/')) || '/') === path) void reload(path);
  }), [sessionId, path, reload]);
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
  useEffect(() => {
    if (viewMode !== 'thumbnails') return;
    for (const item of visibleItems.filter(isPreviewImage).slice(0, 8)) {
      if (previewRequestedRef.current.has(item.path)) continue;
      previewRequestedRef.current.add(item.path);
      void window.ivm.previewSftpImage({ sessionId, path: item.path }).then((result) => {
        if (result.ok) setImagePreviews((current) => ({ ...current, [item.path]: result.data.dataUrl }));
      }).catch(() => undefined);
    }
  }, [sessionId, viewMode, visibleItems]);

  useEffect(() => {
    const handleMove = (event: MouseEvent) => {
      const resizing = resizeRef.current;
      if (!resizing) return;
      const minimum = resizing.key === 'name' ? 180 : 80;
      setColumnWidths((current) => ({ ...current, [resizing.key]: Math.max(minimum, resizing.startWidth + event.clientX - resizing.startX) }));
    };
    const handleUp = () => { resizeRef.current = null; };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => { window.removeEventListener('mousemove', handleMove); window.removeEventListener('mouseup', handleUp); };
  }, []);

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

  const selectRow = (event: ReactMouseEvent<HTMLElement>, item: SftpEntryDTO) => {
    let nextPaths: string[];
    if (event.shiftKey && anchorPath) {
      const from = visibleItems.findIndex((entry) => entry.path === anchorPath);
      const to = visibleItems.findIndex((entry) => entry.path === item.path);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to); const end = Math.max(from, to);
        nextPaths = visibleItems.slice(start, end + 1).map((entry) => entry.path);
        setSelectedPaths(nextPaths);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      nextPaths = selectedPaths.includes(item.path) ? selectedPaths.filter((value) => value !== item.path) : [...selectedPaths, item.path];
      setSelectedPaths(nextPaths);
      setAnchorPath(item.path);
    } else {
      nextPaths = [item.path];
      setSelectedPaths(nextPaths);
      setAnchorPath(item.path);
    }
  };

  const toggleSort = (key: SortKey) => setSort((current) => current.key === key
    ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
    : { key, direction: 'asc' });

  const upload = () => !readOnly && void perform('Enviando arquivos para o servidor…', async () => {
    const result = await unwrap(window.ivm.uploadSftp({ sessionId, path }));
    if (result.count) { onNotice(`${result.count} arquivo(s) enviado(s) para ${path}.`); await reload(path); onChanged(); }
    else setStatus('Envio cancelado ou nenhum arquivo selecionado.');
  });

  const uploadDroppedFiles = (targetPath: string, files: File[]) => !readOnly && void perform(`Enviando ${files.length} arquivo(s) para ${targetPath}…`, async () => {
    const result = await unwrap(window.ivm.uploadSftpDropped({ sessionId, path: targetPath, files }));
    if (result.count) {
      onNotice(`${result.count} arquivo(s) enviado(s) para ${targetPath}.`);
      await reload(path);
      onChanged();
    } else setStatus('Envio cancelado.');
  });

  const moveRemoteFiles = (sourcePaths: string[], destinationPath: string) => !readOnly && void perform(`Movendo ${sourcePaths.length} item(ns) para ${destinationPath}…`, async () => {
    let result: SftpTransferResultDTO;
    try { result = await unwrap(window.ivm.moveSftp({ sessionId, paths: sourcePaths, destinationPath })); }
    catch (error) { await reload(path); onChanged(); throw error; }
    if (result.count) {
      setStatus(`${result.count} item(ns) movido(s) para ${destinationPath}.`);
      onNotice(`${result.count} item(ns) movido(s) para ${destinationPath}.`);
      await reload(path);
      onChanged();
    }
  });

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (readOnly || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  };

  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    setDropTargetPath(null);
    const files = Array.from(event.dataTransfer.files);
    if (readOnly || !files.length || busy || loading) return;
    uploadDroppedFiles(path, files);
  };

  const handleDirectoryDragOver = (event: ReactDragEvent<HTMLElement>, item: SftpEntryDTO) => {
    if (readOnly || item.kind !== 'directory' || busy || loading || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
    setDropTargetPath(item.path);
  };

  const handleDirectoryDragLeave = (event: ReactDragEvent<HTMLElement>, item: SftpEntryDTO) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      setDropTargetPath((current) => current === item.path ? null : current);
    }
  };

  const handleDirectoryDrop = (event: ReactDragEvent<HTMLElement>, item: SftpEntryDTO) => {
    if (item.kind !== 'directory') return;
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    setDropTargetPath(null);
    const files = Array.from(event.dataTransfer.files);
    if (readOnly || !files.length || busy || loading) return;
    uploadDroppedFiles(item.path, files);
  };

  const downloadOne = (item: SftpEntryDTO) => {
    if (item.kind !== 'file') return;
    void perform('Preparando download…', async () => {
      const result = await unwrap(window.ivm.downloadSftp({ sessionId, path: item.path }));
      if (result.count) { setStatus(`Download concluído: ${item.name}`); onNotice(`Download concluído: ${item.name}.`); }
      else setStatus('Download cancelado.');
    });
  };

  const openContextMenu = (event: ReactMouseEvent<HTMLElement>, item: SftpEntryDTO) => {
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
    if (readOnly || !actionName.trim()) return;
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
    if (readOnly || deleteTargets.length === 0) return;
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

  const isDraggableRemoteItem = (item: SftpEntryDTO) => isMovableSftpEntry(item);
  const dragPathsForItem = (item: SftpEntryDTO) => selectedPaths.includes(item.path)
    ? selectedItems.filter(isDraggableRemoteItem).map((entry) => entry.path)
    : [item.path];

  const pointerDrag = useSftpPointerDrag({
    isPrepared: isDragPrepared,
    prepare: prepareDrag,
    onMove: (paths, destination) => { if (!readOnly) moveRemoteFiles(paths, destination); },
    onExternalStart: (paths) => window.ivm.startSftpDrag({ sessionId, paths }),
    onStatus: setStatus,
  });

  const beginColumnResize = (key: ColumnKey, event: ReactMouseEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    resizeRef.current = { key, startX: event.clientX, startWidth: columnWidths[key] };
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const tag = target.tagName.toLocaleLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
    if (typing || (target.closest('button') && !target.closest('[data-file-key]')) || event.altKey) return;
    const current=target.closest('[data-file-key]')?.getAttribute('data-file-key')??selectedPaths.at(-1);
    const index=visibleItems.findIndex(item=>item.path===current);
    const item=visibleItems[index];
    if(!busy&&!loading&&!event.ctrlKey&&!event.metaKey) {
      const key=viewMode==='thumbnails'?(event.key==='ArrowRight'?'ArrowDown':event.key==='ArrowLeft'?'ArrowUp':event.key):event.key;
      const next=listIndex(key,index,visibleItems.length);
      if(next!==undefined) {
        event.preventDefault();
        const path=visibleItems[next]!.path;
        if(event.shiftKey&&anchorPath){const start=visibleItems.findIndex(i=>i.path===anchorPath);setSelectedPaths(start<0?[path]:visibleItems.slice(Math.min(start,next),Math.max(start,next)+1).map(i=>i.path));}
        else{setSelectedPaths([path]);setAnchorPath(path);}
        focusItem(keyedItem(event.currentTarget,'data-file-key',path));
        return;
      }
      if(event.key==='Backspace'||(viewMode==='list'&&event.key==='ArrowLeft')){event.preventDefault();event.currentTarget.focus();if(path!=='/')navigate(parentRemote(path));return;}
      if(item&&(event.key==='Enter'||(viewMode==='list'&&event.key==='ArrowRight'&&(item.kind==='directory'||item.kind==='symlink')))){
        event.preventDefault();
        if(item.kind==='directory'||item.kind==='symlink'){event.currentTarget.focus();navigate(item.path);}
        else if(item.kind==='file')onOpenFile(item);
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === 'a') {
      event.preventDefault(); setSelectedPaths(visibleItems.map((item) => item.path)); setAnchorPath(visibleItems[0]?.path ?? null);
    } else if (event.key === 'Delete' && !readOnly && selectedItems.length) {
      event.preventDefault(); setDeleteTargets(selectedItems);
    } else if (event.key === 'F2' && !readOnly && selectedItems.length === 1) {
      event.preventDefault(); setAction('rename'); setActionName(selectedItems[0]!.name);
    } else if (event.key === 'Escape') setSelectedPaths([]);
  };

  const sortIndicator = (key: SortKey) => sort.key === key ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : '';
  const selectedDescription = selectedItems.length === 0 ? 'Nenhum item selecionado'
    : selectedItems.length === 1 ? selectedItems[0]!.path : `${selectedItems.length} itens selecionados`;

  return (
    <section className={`sftp-manager${dragActive ? ' sftp-drag-active' : ''}`} aria-label={`Gerenciador de arquivos ${profile.name}`} tabIndex={0} onKeyDown={handleKeyDown} onDragOver={handleDragOver} onDragLeave={(event) => { const next = event.relatedTarget; if (!(next instanceof Node) || !event.currentTarget.contains(next)) { setDragActive(false); setDropTargetPath(null); } }} onDrop={handleDrop}>
      {dragActive && <div className="sftp-drop-overlay" aria-live="polite"><div><strong>Solte para enviar ao servidor</strong><span>Destino: {dropTargetPath ?? path}</span></div></div>}
      <div className="sftp-toolbar" role="toolbar" aria-label="Operações de arquivos">
        <button onClick={() => navigate(parentRemote(path))} disabled={loading || busy || path === '/'} title="Subir para a pasta anterior">↑ Subir</button>
        <button onClick={() => navigate(path)} disabled={loading || busy} title="Atualizar lista">↻ Atualizar</button>
        <span className="sftp-toolbar-separator" />
        <button className="primary" onClick={() => { setAction('mkdir'); setActionName(''); }} disabled={readOnly || busy || loading}>＋ Nova pasta</button>
        <button onClick={upload} disabled={readOnly || busy || loading} title="Selecionar arquivos ou arrastar arquivos do computador para esta janela">⇧ Enviar</button>
        <button onClick={download} disabled={!canDownload || busy} title="Baixar arquivo(s) selecionado(s)">⇩ Baixar{selectedItems.length > 1 ? ` (${selectedItems.length})` : ''}</button>
        <button onClick={() => { if (selectedItems.length === 1) { setAction('rename'); setActionName(selectedItems[0]!.name); } }} disabled={readOnly || selectedItems.length !== 1 || busy}>✎ Renomear</button>
        <button className="danger" onClick={() => setDeleteTargets(selectedItems)} disabled={readOnly || selectedItems.length === 0 || busy}>⌫ Excluir{selectedItems.length > 1 ? ` (${selectedItems.length})` : ''}</button>
        <button onClick={copySelectedPaths} disabled={selectedItems.length === 0 || busy} title="Copiar caminho remoto">⧉ Caminho</button>
        <button onClick={onClose} disabled={busy || loading} title={closeLabel === 'Terminal SSH' ? 'Voltar ao terminal SSH' : closeLabel}>↩ {closeLabel}</button>
        <span className="sftp-toolbar-spacer" />
        <div className="sftp-view-switch" role="group" aria-label="Modo de exibição">
          <button type="button" className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} aria-pressed={viewMode === 'list'} title="Exibição em lista">☷</button>
          <button type="button" className={viewMode === 'thumbnails' ? 'active' : ''} onClick={() => setViewMode('thumbnails')} aria-pressed={viewMode === 'thumbnails'} title="Exibição em miniaturas">▦</button>
        </div>
        <label className="sftp-item-scale" title="Tamanho dos itens"><span>Tamanho</span><input aria-label="Tamanho dos itens" type="range" min={1} max={3} step={1} value={itemSize} onChange={(event) => setItemSize(Number(event.target.value))} /></label>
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

      <div className={`sftp-table-wrap sftp-view-${viewMode} sftp-density-${itemSize}${pointerDrag.visual?.destinationPath === path ? ' pointer-drop-target' : ''}`} data-sftp-drop-path={path} aria-busy={loading || busy}>
        {viewMode === 'list' ? (
          <table className="sftp-table">
            <colgroup>
              <col style={{ width: columnWidths.name }} /><col style={{ width: columnWidths.kind }} />
              <col style={{ width: columnWidths.size }} /><col style={{ width: columnWidths.modifiedAt }} /><col style={{ width: columnWidths.permissions }} />
            </colgroup>
            <thead><tr>
              <th><button className="sftp-sort" onClick={() => toggleSort('name')}>Nome{sortIndicator('name')}</button><span className="sftp-column-resize" onMouseDown={(event) => beginColumnResize('name', event)} /></th>
              <th><button className="sftp-sort" onClick={() => toggleSort('kind')}>Tipo{sortIndicator('kind')}</button><span className="sftp-column-resize" onMouseDown={(event) => beginColumnResize('kind', event)} /></th>
              <th className="right"><button className="sftp-sort" onClick={() => toggleSort('size')}>Tamanho{sortIndicator('size')}</button><span className="sftp-column-resize" onMouseDown={(event) => beginColumnResize('size', event)} /></th>
              <th><button className="sftp-sort" onClick={() => toggleSort('modifiedAt')}>Modificado{sortIndicator('modifiedAt')}</button><span className="sftp-column-resize" onMouseDown={(event) => beginColumnResize('modifiedAt', event)} /></th>
              <th><span className="sftp-column-title">Permissões</span><span className="sftp-column-resize" onMouseDown={(event) => beginColumnResize('permissions', event)} /></th>
            </tr></thead>
            <tbody>
              {visibleItems.map((item) => {
                const presentation = getSftpFilePresentation(item);
                const dragPaths = dragPathsForItem(item);
                return (
                  <tr key={item.path} tabIndex={-1} data-file-key={item.path} className={`${selectedPaths.includes(item.path) ? 'selected' : ''}${dropTargetPath === item.path || pointerDrag.visual?.destinationPath === item.path ? ' drop-target' : ''}${isDragPreparing(dragPaths) ? ' drag-preparing' : ''}`} aria-selected={selectedPaths.includes(item.path)}
                    data-sftp-drop-path={!readOnly && item.kind === 'directory' ? item.path : undefined} data-sftp-no-drop={readOnly || item.kind !== 'directory' ? 'true' : undefined} data-sftp-draggable={isMovableSftpEntry(item) ? 'true' : undefined}
                    onPointerDown={(event) => {
                      if (isDraggableRemoteItem(item)) {
                        if (!selectedPaths.includes(item.path) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                          setSelectedPaths([item.path]); setAnchorPath(item.path);
                        }
                        pointerDrag.onPointerDown(event, dragPaths, item.name);
                      }
                    }} onPointerMove={pointerDrag.onPointerMove} onPointerUp={pointerDrag.onPointerUp} onPointerCancel={pointerDrag.onPointerCancel}
                    onDragOver={(event) => handleDirectoryDragOver(event, item)} onDragLeave={(event) => handleDirectoryDragLeave(event, item)} onDrop={(event) => handleDirectoryDrop(event, item)}
                    onClick={(event) => { if (pointerDrag.consumeSuppressedClick()) { event.preventDefault(); return; } event.currentTarget.focus({preventScroll:true}); selectRow(event, item); }}
                    onDoubleClick={() => { if (item.kind === 'directory' || item.kind === 'symlink') navigate(item.path); else if (item.kind === 'file') onOpenFile(item); }}
                    onContextMenu={(event) => openContextMenu(event, item)}>
                    <td><SftpFileIcon name={item.name} kind={presentation.icon} className={`sftp-file-icon tone-${presentation.tone}`} /><span className="sftp-file-name">{item.name}</span>{item.kind === 'symlink' && <small className="sftp-link-tag">link</small>}</td>
                    <td>{presentation.label}</td>
                    <td className="right sftp-mono">{item.kind === 'directory' ? '—' : formatSize(item.size)}</td>
                    <td>{formatDate(item.modifiedAt)}</td>
                    <td className="sftp-mono">{item.permissions}</td>
                  </tr>
                );
              })}
              {!loading && visibleItems.length === 0 && <tr><td colSpan={5} className="sftp-empty">{filter ? 'Nenhum item corresponde ao filtro.' : showHidden ? 'Esta pasta está vazia.' : 'Pasta vazia ou sem itens ocultos visíveis.'}</td></tr>}
            </tbody>
          </table>
        ) : (
          <div className="sftp-thumbnail-grid" role="list" aria-label="Arquivos em miniaturas">
            {visibleItems.map((item) => {
              const presentation = getSftpFilePresentation(item);
              const dragPaths = dragPathsForItem(item);
              return (
                <article key={item.path} tabIndex={-1} data-file-key={item.path} role="listitem" className={`sftp-thumbnail-card${selectedPaths.includes(item.path) ? ' selected' : ''}${dropTargetPath === item.path || pointerDrag.visual?.destinationPath === item.path ? ' drop-target' : ''}${isDragPreparing(dragPaths) ? ' drag-preparing' : ''}`}
                  data-sftp-drop-path={!readOnly && item.kind === 'directory' ? item.path : undefined} data-sftp-no-drop={readOnly || item.kind !== 'directory' ? 'true' : undefined} data-sftp-draggable={isMovableSftpEntry(item) ? 'true' : undefined}
                  onPointerDown={(event) => {
                    if (isDraggableRemoteItem(item)) {
                      if (!selectedPaths.includes(item.path) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                        setSelectedPaths([item.path]); setAnchorPath(item.path);
                      }
                      pointerDrag.onPointerDown(event, dragPaths, item.name);
                    }
                  }} onPointerMove={pointerDrag.onPointerMove} onPointerUp={pointerDrag.onPointerUp} onPointerCancel={pointerDrag.onPointerCancel}
                  onDragOver={(event) => handleDirectoryDragOver(event, item)} onDragLeave={(event) => handleDirectoryDragLeave(event, item)} onDrop={(event) => handleDirectoryDrop(event, item)}
                  onClick={(event) => { if (pointerDrag.consumeSuppressedClick()) { event.preventDefault(); return; } event.currentTarget.focus({preventScroll:true}); selectRow(event, item); }}
                  onDoubleClick={() => { if (item.kind === 'directory' || item.kind === 'symlink') navigate(item.path); else if (item.kind === 'file') onOpenFile(item); }}
                  onContextMenu={(event) => openContextMenu(event, item)}>
                  <div className="sftp-thumbnail-preview">
                    {imagePreviews[item.path] ? <img src={imagePreviews[item.path]} alt={`Prévia de ${item.name}`} draggable={false} /> : <SftpFileIcon name={item.name} kind={presentation.icon} className={`sftp-file-icon tone-${presentation.tone}`} />}
                  </div>
                  <strong title={item.name}>{item.name}</strong>
                  <small>{presentation.label}{item.kind === 'directory' ? '' : ` · ${formatSize(item.size)}`}</small>
                  {isDragPreparing(dragPaths) && <span className="sftp-thumbnail-preparing">Preparando arraste…</span>}
                </article>
              );
            })}
            {!loading && visibleItems.length === 0 && <div className="sftp-empty sftp-grid-empty">{filter ? 'Nenhum item corresponde ao filtro.' : 'Esta pasta está vazia.'}</div>}
          </div>
        )}
        {loading && <div className="sftp-loading">Carregando diretório…</div>}
        {busy && <div className="sftp-loading">{busyMessage || 'Processando…'}</div>}
      </div>

      {pointerDrag.visual && <div className="sftp-pointer-drag-ghost" style={{ left: pointerDrag.visual.x, top: pointerDrag.visual.y }} aria-hidden="true">
        <SftpFileIcon kind="file" className="sftp-pointer-drag-icon" size={22} /><strong>{pointerDrag.visual.label}</strong>
        {pointerDrag.visual.paths.length > 1 && <small>+{pointerDrag.visual.paths.length - 1} item(ns)</small>}
        {pointerDrag.visual.preparing && <small>Preparando cópia…</small>}
      </div>}

      <div className="sftp-selection-info">
        <span>{selectedDescription}</span>
        {selectedItems.length > 0 && <span>{selectedItems.filter((item) => item.kind === 'file').length} arquivo(s) · {selectedItems.filter((item) => item.kind === 'directory').length} pasta(s)</span>}
        <span className="sftp-shortcuts">{readOnly ? 'Somente leitura · Ctrl+A selecionar · Baixe ou copie arquivos ao sair da janela' : 'Ctrl+A selecionar · Arraste o item para mover no servidor ou copie ao sair da janela · F2 renomear · Delete excluir'}</span>
      </div>
      <footer className="sftp-statusbar"><span>{status}</span><span>{visibleItems.length} de {items.length} item(ns)</span><span>{profile.username}@{profile.host}</span></footer>

      {contextMenu && (() => {
        const item = contextMenu.item;
        const items: MenuItem[] = [
          { label: 'Abrir pasta', disabled: item.kind !== 'directory' && item.kind !== 'symlink', onClick: () => navigate(item.path) },
          { label: 'Abrir arquivo', disabled: item.kind !== 'file', onClick: () => onOpenFile(item) },
          { label: 'Baixar arquivo…', disabled: item.kind !== 'file', onClick: () => downloadOne(item) },
          { separator: true, label: '' },
          { label: 'Renomear…', disabled:readOnly, onClick: () => { setSelectedPaths([item.path]); setAction('rename'); setActionName(item.name); } },
          { label: 'Copiar caminho remoto', onClick: () => { void perform('Copiando caminho…', async () => { await unwrap(window.ivm.writeClipboard(item.path)); onNotice('Caminho remoto copiado.'); }); } },
          { label: 'Excluir…', disabled:readOnly, danger: true, onClick: () => setDeleteTargets(selectedPaths.includes(item.path) ? selectedItems : [item]) },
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
