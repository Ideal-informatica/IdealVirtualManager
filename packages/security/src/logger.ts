import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact, redactString } from './redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSink = (line: string) => void;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  now?: () => Date;
  base?: Record<string, unknown>;
}

/** Logs estruturados (JSON por linha), timestamp UTC, com redação obrigatória de segredos. */
export function createLogger(sink: LogSink, options: LoggerOptions = {}): Logger {
  const now = options.now ?? (() => new Date());
  const base = options.base ?? {};

  const write = (level: LogLevel, msg: string, fields?: Record<string, unknown>) => {
    const record = redact({ ...base, ...fields }) as Record<string, unknown>;
    sink(JSON.stringify({ ts: now().toISOString(), level, msg: redactString(msg), ...record }));
  };

  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
    child: (fields) => createLogger(sink, { now, base: { ...base, ...fields } }),
  };
}

/** Sink de arquivo com permissão restrita ao usuário local (0600). */
export function createFileSink(filePath: string): LogSink {
  mkdirSync(dirname(filePath), { recursive: true });
  if (!existsSync(filePath)) closeSync(openSync(filePath, 'a', 0o600));
  try { chmodSync(filePath, 0o600); } catch { /* Windows: ACL do perfil do usuário */ }
  return (line) => appendFileSync(filePath, `${line}\n`, { encoding: 'utf8' });
}
