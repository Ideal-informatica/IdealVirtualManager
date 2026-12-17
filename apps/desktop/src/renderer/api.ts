import type { IpcResult } from '@ivm/shared';

export class ApiError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'ApiError'; }
}

export async function unwrap<T>(call: Promise<IpcResult<T>>): Promise<T> {
  const res = await call;
  if (!res.ok) throw new ApiError(res.error.code, res.error.message);
  return res.data;
}

export const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : 'Falha inesperada.';
