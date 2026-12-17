import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ConnectionStatus } from '@ivm/core';
import { STATUS_LABELS } from './labels';

export function StatusBadge({ status }: { status: ConnectionStatus }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABELS[status]}</span>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function ErrorBanner({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null;
  return (
    <div className="error-banner" role="alert">
      <span>{message}</span>
      <button className="link" onClick={onClose}>Fechar</button>
    </div>
  );
}

export function ConfirmDialog(props: {
  title: string; summary: Array<[string, string]>; confirmLabel: string;
  /** Confirmação reforçada: o botão só habilita depois de marcar esta caixa. */
  requireAck?: string;
  onConfirm: () => void; onCancel: () => void;
}) {
  const [ack, setAck] = useState(false);
  return (
    <div className="overlay">
      <div className="dialog" role="alertdialog" aria-labelledby="dlg-title">
        <h3 id="dlg-title">{props.title}</h3>
        <dl>
          {props.summary.map(([k, v]) => (
            <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
        {props.requireAck && (
          <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {props.requireAck}</label>
        )}
        <div className="actions">
          <button onClick={props.onCancel}>Cancelar</button>
          <button className="danger" disabled={Boolean(props.requireAck) && !ack} onClick={props.onConfirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export interface MenuItem { label: string; onClick?: () => void; disabled?: boolean; danger?: boolean; separator?: boolean }

/** Menu de contexto (botão direito). Fecha com clique fora, Esc, resize ou perda de foco. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useEffect(() => {
    const outside = (e: Event) => { if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return; onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', esc);
    window.addEventListener('blur', onClose); window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', esc);
      window.removeEventListener('blur', onClose); window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y]);
  return (
    <div ref={ref} className="ctx" role="menu" style={{ left: pos.x, top: pos.y }}>
      {items.map((it, i) => it.separator ? <hr key={i} /> : (
        <button key={i} role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled}
          onClick={() => { onClose(); it.onClick?.(); }}>{it.label}</button>
      ))}
    </div>
  );
}
