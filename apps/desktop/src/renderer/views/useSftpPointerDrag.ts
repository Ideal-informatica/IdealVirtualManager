import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

interface DragVisual {
  paths: string[];
  label: string;
  x: number;
  y: number;
  destinationPath: string | null;
  preparing: boolean;
}

interface DragSession {
  pointerId: number;
  paths: string[];
  label: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  source: HTMLElement;
  started: boolean;
  externalStarted: boolean;
  preparingExternal: boolean;
  externalStartTimer: number | null;
}

interface Options {
  isPrepared: (paths: string[]) => boolean;
  prepare: (paths: string[]) => Promise<boolean>;
  onMove: (paths: string[], destinationPath: string) => void;
  onExternalStart: (paths: string[]) => void;
  onStatus?: (message: string) => void;
}

const DRAG_THRESHOLD = 6;
const EXTERNAL_DRAG_START_DELAY_MS = 100;

function applicationBounds() {
  return {
    left: window.screenX || 0,
    top: window.screenY || 0,
    width: window.outerWidth || window.innerWidth,
    height: window.outerHeight || window.innerHeight,
  };
}

function isOutsideApplication(screenX: number, screenY: number): boolean {
  const { left, top, width, height } = applicationBounds();
  return screenX < left || screenY < top || screenX >= left + width || screenY >= top + height;
}

/** Pré-carrega somente quando o gesto está se aproximando de uma borda de saída. */
function isApproachingApplicationEdge(screenX: number, screenY: number, previousX: number, previousY: number): boolean {
  const { left, top, width, height } = applicationBounds();
  const margin = 96;
  return (screenX <= left + margin && screenX < previousX)
    || (screenY <= top + margin && screenY < previousY)
    || (screenX >= left + width - margin && screenX > previousX)
    || (screenY >= top + height - margin && screenY > previousY);
}

function destinationAt(clientX: number, clientY: number, fallback: EventTarget | null): string | null {
  const point = typeof document.elementFromPoint === 'function'
    ? document.elementFromPoint(clientX, clientY) as HTMLElement | null
    : null;
  const target = point ?? (fallback instanceof HTMLElement ? fallback : null);
  if (!target || target.closest('[data-sftp-no-drop="true"]')) return null;
  const dropTarget = target.closest<HTMLElement>('[data-sftp-drop-path]');
  return dropTarget?.dataset.sftpDropPath ?? null;
}

/**
 * Drag nativo do Windows iniciado somente depois que o ponteiro sai da janela.
 * Enquanto permanece dentro do IVM, o gesto é controlado por Pointer Events:
 * isso preserva o drop interno entre diretórios sem iniciar um DoDragDrop prematuro.
 */
export function useSftpPointerDrag({ isPrepared, prepare, onMove, onExternalStart, onStatus }: Options) {
  const active = useRef<DragSession | null>(null);
  const suppressClick = useRef(false);
  const [visual, setVisual] = useState<DragVisual | null>(null);

  const startExternal = useCallback((drag: DragSession) => {
    if (drag.externalStarted || !isOutsideApplication(drag.screenX, drag.screenY) || !isPrepared(drag.paths)) return;
    if (drag.externalStartTimer !== null) window.clearTimeout(drag.externalStartTimer);
    drag.externalStartTimer = null;
    drag.externalStarted = true;
    try { drag.source.releasePointerCapture(drag.pointerId); } catch { /* captura já liberada */ }
    active.current = null;
    setVisual(null);
    onStatus?.(`Copiando ${drag.paths.length} item(ns) para o computador…`);
    onExternalStart(drag.paths);
  }, [isPrepared, onExternalStart, onStatus]);

  const scheduleExternalStart = useCallback((drag: DragSession) => {
    if (drag.externalStartTimer !== null || drag.externalStarted) return;
    drag.externalStartTimer = window.setTimeout(() => {
      drag.externalStartTimer = null;
      if (active.current === drag) startExternal(drag);
    }, EXTERNAL_DRAG_START_DELAY_MS);
  }, [startExternal]);

  const prepareExternal = useCallback((drag: DragSession) => {
    if (drag.externalStarted || drag.preparingExternal || isPrepared(drag.paths)) return;
    drag.preparingExternal = true;
    setVisual((previous) => previous ? { ...previous, preparing: true } : previous);
    onStatus?.('Preparando os itens para copiar ao computador…');
    void prepare(drag.paths).then((ready) => {
      if (active.current !== drag) return;
      drag.preparingExternal = false;
      if (!ready) {
        setVisual((previous) => previous ? { ...previous, preparing: false } : previous);
        onStatus?.('Não foi possível preparar os itens. Tente arrastar novamente.');
        return;
      }
      if (isOutsideApplication(drag.screenX, drag.screenY)) scheduleExternalStart(drag);
      else setVisual((previous) => previous ? { ...previous, preparing: false } : previous);
    });
  }, [isPrepared, onStatus, prepare, scheduleExternalStart]);

  const tryStartExternal = useCallback((drag: DragSession) => {
    if (drag.externalStarted || !isOutsideApplication(drag.screenX, drag.screenY)) return;
    if (isPrepared(drag.paths)) scheduleExternalStart(drag);
    else prepareExternal(drag);
  }, [isPrepared, prepareExternal, scheduleExternalStart]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>, paths: string[], label: string) => {
    if (event.button !== 0 || !paths.length || active.current) return;
    const source = event.currentTarget;
    active.current = {
      pointerId: event.pointerId,
      paths: [...paths],
      label,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      source,
      started: false,
      externalStarted: false,
      preparingExternal: false,
      externalStartTimer: null,
    };
    try { source.setPointerCapture(event.pointerId); } catch { /* ambiente sem Pointer Capture */ }
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = active.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const previousScreenX = drag.screenX;
    const previousScreenY = drag.screenY;
    drag.screenX = event.screenX;
    drag.screenY = event.screenY;

    if (!drag.started) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < DRAG_THRESHOLD) return;
      drag.started = true;
      suppressClick.current = true;
      event.preventDefault();
    }

    const targetPath = destinationAt(event.clientX, event.clientY, event.target);
    setVisual({ paths: drag.paths, label: drag.label, x: event.clientX + 14, y: event.clientY + 14, destinationPath: targetPath, preparing: drag.preparingExternal });
    if (isOutsideApplication(drag.screenX, drag.screenY)) tryStartExternal(drag);
    else {
      if (drag.externalStartTimer !== null) window.clearTimeout(drag.externalStartTimer);
      drag.externalStartTimer = null;
      if (!isPrepared(drag.paths) && isApproachingApplicationEdge(drag.screenX, drag.screenY, previousScreenX, previousScreenY)) prepareExternal(drag);
    }
  }, [isPrepared, prepareExternal, tryStartExternal]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = active.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    active.current = null;
    if (drag.externalStartTimer !== null) window.clearTimeout(drag.externalStartTimer);
    drag.externalStartTimer = null;
    try { drag.source.releasePointerCapture(drag.pointerId); } catch { /* captura já liberada */ }
    setVisual(null);

    if (!drag.started || drag.externalStarted) return;
    const destinationPath = destinationAt(event.clientX, event.clientY, event.target);
    if (!destinationPath) {
      onStatus?.('Arraste cancelado. Solte o item sobre uma pasta do servidor ou fora da janela para copiar ao computador.');
      return;
    }
    onMove(drag.paths, destinationPath);
  }, [onMove, onStatus]);

  const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!active.current || active.current.pointerId !== event.pointerId) return;
    if (active.current.externalStartTimer !== null) window.clearTimeout(active.current.externalStartTimer);
    active.current.externalStartTimer = null;
    active.current = null;
    setVisual(null);
  }, []);

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClick.current) return false;
    suppressClick.current = false;
    return true;
  }, []);

  return { visual, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, consumeSuppressedClick };
}
