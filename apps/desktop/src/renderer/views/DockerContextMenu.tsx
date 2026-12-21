import { useLayoutEffect, useRef } from 'react';

export interface DockerMenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
}

export function DockerContextMenu({ x, y, title, items, close }: {
  x: number; y: number; title: string; items: DockerMenuItem[]; close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Position above/beside the pointer when there is insufficient room.
    const bounds = element.getBoundingClientRect();
    element.style.left = Math.max(4, Math.min(x, window.innerWidth - bounds.width - 4)) + 'px';
    element.style.top = Math.max(4, Math.min(y, window.innerHeight - bounds.height - 4)) + 'px';
    element.querySelector<HTMLButtonElement>('button')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!element.contains(event.target as Node)) close();
    };
    const resize = () => close();
    document.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('resize', resize);
    };
  }, [x, y, close]);

  return <div ref={ref} className="docker-context-menu" role="menu" aria-label={title}
    style={{ left: x, top: y }} onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(); return; }
      const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length
        : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
          : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
    }}>
    <div className="docker-context-title">{title}</div>
    {items.map(({ label, run, danger }) => <button type="button" className={danger ? 'docker-danger' : undefined}
      key={label} role="menuitem" onClick={() => { close(); run(); }}>{label}</button>)}
  </div>;
}
