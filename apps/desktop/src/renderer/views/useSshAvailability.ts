import { useEffect, useState } from 'react';
import type { SshAvailability, SshProfileDTO } from '@ivm/shared';
import { unwrap } from '../api';

export const availabilityLabels = {
  online: 'Online', offline: 'Offline', checking: 'Aguarde', unknown: 'Indefinido',
};

export function useSshAvailability(profiles: SshProfileDTO[], visible: boolean) {
  const [states, setStates] = useState<Record<string, SshAvailability>>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!visible || !profiles.length) return;
    let disposed = false, running = false;
    let timer: number | undefined;
    async function refresh() {
      window.clearTimeout(timer);
      if (running || document.hidden || disposed) return;
      running = true;
      let index = 0;
      const worker = async () => {
        while (!disposed && !document.hidden) {
          const profile = profiles[index++];
          if (!profile) return;
          let state: SshAvailability = 'unknown';
          try { state = await unwrap(window.ivm.checkSshAvailability(profile.id)); }
          catch { /* Falha no IPC não indica queda do servidor. */ }
          if (!disposed) setStates(prev => prev[profile.id] === state ? prev : { ...prev, [profile.id]: state });
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, profiles.length) }, worker));
      running = false;
      if (!disposed && !document.hidden) timer = window.setTimeout(refresh, 15000);
    }
    const wake = () => { void refresh(); };
    document.addEventListener('visibilitychange', wake);
    wake();
    return () => { disposed = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [profiles, visible, revision]);
  return { status: (id: string) => states[id] ?? 'checking', refresh: () => setRevision(v => v + 1) };
}
