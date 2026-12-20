import { useCallback, useRef, useState } from 'react';
import { errorMessage, unwrap } from '../api';

const keyFor = (paths: string[]): string => [...paths].sort((a, b) => a.localeCompare(b)).join('\0');
const LOCAL_CACHE_TTL_MS = 14 * 60 * 1000;

export function useSftpDragPreparation(sessionId: string, onError: (message: string | null) => void) {
  const [preparedKeys, setPreparedKeys] = useState<string[]>([]);
  const [preparingKeys, setPreparingKeys] = useState<string[]>([]);
  const pending = useRef(new Map<string, Promise<boolean>>());
  const preparedAt = useRef(new Map<string, number>());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const isPrepared = useCallback((paths: string[]) => {
    const timestamp = preparedAt.current.get(keyFor(paths));
    return timestamp !== undefined && Date.now() - timestamp < LOCAL_CACHE_TTL_MS;
  }, [preparedKeys]);
  const isPreparing = useCallback((paths: string[]) => preparingKeys.includes(keyFor(paths)), [preparingKeys]);
  const prepare = useCallback((paths: string[]): Promise<boolean> => {
    const key = keyFor(paths);
    const preparedTimestamp = preparedAt.current.get(key);
    if (!paths.length) return Promise.resolve(false);
    if (preparedTimestamp !== undefined && Date.now() - preparedTimestamp < LOCAL_CACHE_TTL_MS) return Promise.resolve(true);
    if (preparedTimestamp !== undefined) preparedAt.current.delete(key);
    const active = pending.current.get(key);
    if (active) return active;

    setPreparingKeys((current) => current.includes(key) ? current : [...current, key]);
    const task = unwrap(window.ivm.prepareSftpDrag({ sessionId, paths }))
      .then(() => {
        preparedAt.current.set(key, Date.now());
        setPreparedKeys((current) => current.includes(key) ? current : [...current, key]);
        return true;
      })
      .catch((error: unknown) => { onErrorRef.current(errorMessage(error)); return false; })
      .finally(() => {
        pending.current.delete(key);
        setPreparingKeys((current) => current.filter((value) => value !== key));
      });
    pending.current.set(key, task);
    return task;
  }, [sessionId, preparedKeys]);

  return { isPrepared, isPreparing, prepare };
}
