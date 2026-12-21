import { useCallback, useEffect, useState } from 'react';

type Panel = 'virtualization' | 'servers' | 'files';
const names = { virtualization: 'virtualização', servers: 'servidores', files: 'arquivos SFTP' };
const key = (panel: Panel) => 'ivm.sidebar.' + panel;

function readHidden(panel: Panel) {
  try { return localStorage.getItem(key(panel)) === 'hidden'; }
  catch { return false; }
}

export function useSidebar(panel: Panel | null) {
  const [hidden, setHidden] = useState(() => ({
    virtualization: readHidden('virtualization'), servers: readHidden('servers'), files: readHidden('files'),
  }));
  if (!panel) return { collapsed: undefined, button: null };
  const closed = hidden[panel];
  const label = (closed ? 'Mostrar' : 'Ocultar') + ' lista de ' + names[panel];
  const toggle = () => {
    setHidden(previous => ({ ...previous, [panel]: !closed }));
    try { localStorage.setItem(key(panel), closed ? 'visible' : 'hidden'); }
    catch { /* A preferência permanece válida durante a sessão. */ }
  };
  return {
    collapsed: closed ? panel : undefined,
    button: <button type="button" className="panel-toggle" title={label} aria-label={label}
      aria-expanded={!closed} onClick={toggle}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="M9 4v16" />
        <path d={closed ? 'M14 9l3 3-3 3' : 'M17 9l-3 3 3 3'} />
      </svg>
    </button>,
  };
}

export function useFlash(duration: number, paused: boolean) {
  const [entry, update] = useState<{ text: string } | null>(null);
  const show = useCallback((text: string | null) => update(text ? { text } : null), []);
  useEffect(() => {
    if (!entry || paused) return;
    const timer = window.setTimeout(() => update(current => current === entry ? null : current), duration);
    return () => window.clearTimeout(timer);
  }, [entry, duration, paused]);
  return [entry?.text ?? null, show] as const;
}
