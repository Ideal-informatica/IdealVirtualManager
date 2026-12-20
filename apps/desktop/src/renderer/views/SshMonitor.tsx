import { useEffect, useState } from 'react';
import type { SshMonitorDTO } from '@ivm/shared';
import { unwrap } from '../api';

const icons = {
  host: 'M3 4h18v13H3z M8 21h8m-4-4v4M6 11h3l2-4 3 7 2-3h2',
  cpu: 'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  ram: 'M2 6h20v11H2z M5 10v3m4-3v3m6-3v3m4-3v3M5 17v2m4-2v2m6-2v2m4-2v2',
  down: 'M12 3v13m-6-6 6 6 6-6M4 20h16',
  up: 'M12 17V4m-6 6 6-6 6 6M4 20h16',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 6v6l4 2',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21a8 7 0 0 1 16 0',
  disk: 'M3 14l3-9h12l3 9v5H3z M3 14h18M6 16.5h2m3 0h1',
};
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" className={'ivm-i-' + name} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}
const decimal = (n: number) => n.toFixed(2).replace('.', ',');
const rate = (n: number | null) => n === null ? '—' : decimal(n * 8 / 1e6) + ' Mb/s';
function elapsed(seconds: number) {
  const m = Math.floor(seconds / 60), h = Math.floor(m / 60);
  if (h >= 24) return Math.floor(h / 24) + 'd ' + h % 24 + 'h';
  return h ? h + 'h ' + m % 60 + 'min' : m + 'min';
}
const level = (n: number | null) => n === null ? '' : n >= 90 ? 'high' : n >= 75 ? 'warm' : '';

export function SshMonitor({ sessionId, host, profileName, username }: { sessionId: string; host: string; profileName: string; username: string }) {
  const [sample, setSample] = useState<SshMonitorDTO | null>();
  const [history, setHistory] = useState<number[]>([]);
  useEffect(() => {
    let disposed = false, busy = false;
    let timer: number | undefined;
    const poll = async () => {
      window.clearTimeout(timer);
      if (disposed || busy || document.hidden) return;
      busy = true;
      const started = performance.now();
      let next: SshMonitorDTO | null = null;
      try { next = await unwrap(window.ivm.getSshMonitor(sessionId)); }
      catch { /* Um servidor sem canal exec ainda pode ter um terminal funcional. */ }
      busy = false;
      if (disposed) return;
      setSample(next);
      const cpu = next?.cpu;
      setHistory(prev => cpu == null ? [] : [...prev.slice(-23), cpu]);
      // Compensa o tempo do SSH sem iniciar duas consultas simultâneas.
      const delay = next ? Math.max(100, 1000 - (performance.now() - started)) : 5000;
      if (!document.hidden) timer = window.setTimeout(poll, delay);
    };
    const visibility = () => { void poll(); };
    document.addEventListener('visibilitychange', visibility);
    void poll();
    return () => { disposed = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [sessionId]);

  const s = sample, ram = s?.memory;
  const name = s?.hostname || profileName || host;
  const showAddress = name.toLowerCase() !== host.toLowerCase();
  const title = [...new Set([profileName, name, host])].filter(Boolean).join(' · ');
  const curve = history.map((n, i) => (23 - history.length + i + 1) * 2 + ',' + (17 - n * 0.16)).join(' ');
  return <div className="ivm-monitor" role="group" aria-label="Monitoramento remoto" tabIndex={0}>
    <span className="ivm-host" title={title}>
      <Icon name="host" /><b>{name}</b>{showAddress && <small>· {host}</small>}
    </span>
    {!s ? <span>{s === undefined ? 'Coletando métricas…' : 'Métricas indisponíveis'}</span> : <>
      <span title="Uso da CPU · últimas 24 amostras" className={level(s.cpu)}>
        <Icon name="cpu" />{s.cpu === null ? '—' : s.cpu + '%'}
        <svg className="ivm-trend" aria-hidden="true" width="48" height="18" viewBox="0 0 48 18">
          {history.length > 0 && <><polygon points={((24 - history.length) * 2) + ',18 ' + curve + ' 46,18'} fill="currentColor" opacity=".25" />
          <polyline points={curve} fill="none" stroke="currentColor" strokeWidth="1.5" /></>}
        </svg>
      </span>
      {ram && <span title="Memória usada / total" className={level(100 * ram.used / ram.total)}><Icon name="ram" />{decimal(ram.used / 2 ** 30)} / {decimal(ram.total / 2 ** 30)} GiB</span>}
      {s.nic && <span title={'Recebido e enviado pelo servidor · ' + s.nic}><Icon name="down" />{rate(s.down)}<Icon name="up" />{rate(s.up)}</span>}
      <span title="Tempo ligado"><Icon name="clock" />{elapsed(s.uptime)}</span>
      <span title="Usuário e sessões registradas por who"><Icon name="user" />{s.user || username}{s.sessions && s.sessions > 1 ? ' (×' + s.sessions + ')' : ''}</span>
      {s.root !== null && <span title="Uso do disco raiz" className={level(s.root)}><Icon name="disk" />/: {s.root}%</span>}
      {s.boot !== null && <span title="Uso da partição de inicialização" className={level(s.boot)}>/boot: {s.boot}%</span>}
    </>}
  </div>;
}
