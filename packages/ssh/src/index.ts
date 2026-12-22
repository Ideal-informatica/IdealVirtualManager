import { dockerManager, managementErrors, managementInput } from './docker-manage';
import { dockerCommand, dockerRows } from './docker';
import { openText, type EditorTransport, type TextDocument } from './editor';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rename as renameLocal, stat as statLocal, unlink as unlinkLocal } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { posix } from 'node:path';
import { createMonitor, type MonitorSnapshot } from './monitor';
import { Client } from 'ssh2';
import { AuthenticationError, ProviderUnavailableError, TimeoutError, TlsTrustError, ValidationError } from '@ivm/core';

/** Impressão digital no formato do OpenSSH (`ssh-keygen -lf`): SHA256:<base64 sem padding>. */
export const sshFingerprint = (key: Uint8Array): string => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;

export function keyTypeOf(key: Uint8Array): string {
  const b = Buffer.from(key);
  return b.subarray(4, 4 + b.readUInt32BE(0)).toString('latin1');
}

export function normalizeSshFingerprint(input: string): string {
  const t = input.trim();
  if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(t)) throw new TlsTrustError('Impressão digital SSH inválida (esperado o formato SHA256:...).');
  return t;
}

function mapError(err: Error & { level?: string }, host: string, port: number): Error {
  if (err.level === 'client-authentication') return new AuthenticationError('Usuário, senha ou chave inválidos.');
  if (/verification failed|Host denied/i.test(err.message)) return new TlsTrustError('A chave do host SSH mudou desde a confirmação. Verifique e confirme de novo antes de continuar.');
  if (err.level === 'client-timeout' || /timed out/i.test(err.message)) return new TimeoutError(`Tempo esgotado ao conectar a ${host}:${port}.`);
  if (/passphrase|encrypted private key|cannot parse privatekey|key format/i.test(err.message)) return new AuthenticationError('Chave privada inválida ou passphrase incorreta.');
  return new ProviderUnavailableError(`Falha SSH com ${host}:${port}: ${err.message}`, { cause: err });
}
const asBuffer = (k: Buffer | string): Buffer => (Buffer.isBuffer(k) ? k : Buffer.from(k, 'hex'));

/** Lê SOMENTE a chave do host (aborta antes de qualquer autenticação) para o usuário confirmá-la. */
export function probeHostKey(host: string, port: number, timeoutMs = 8000): Promise<{ fingerprint: string; keyType: string }> {
  return new Promise((resolve, reject) => {
    const c = new Client(); let key: Buffer | null = null; let done = false;
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); c.destroy(); fn(); };
    const ok = () => finish(() => resolve({ fingerprint: sshFingerprint(key!), keyType: keyTypeOf(key!) }));
    const timer = setTimeout(() => finish(() => (key ? ok() : reject(new TimeoutError(`Tempo esgotado ao ler a chave de ${host}:${port}.`)))), timeoutMs);
    c.on('error', (err: Error) => (key ? ok() : finish(() => reject(mapError(err, host, port)))));
    c.on('close', () => { if (key) ok(); });
    c.connect({ host, port, username: 'ivm-probe', readyTimeout: timeoutMs, hostVerifier: (k: Buffer | string) => { key = Buffer.from(asBuffer(k)); return false; } });
  });
}

export interface ShellChannel { monitor?(): Promise<MonitorSnapshot | null>; write(data: string | Uint8Array): void; resize(cols: number, rows: number): void; close(): void }
export interface ShellOptions {
  host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string;
  /** chave do host confirmada pelo usuário; diferente => recusa ANTES de enviar qualquer credencial */
  pin: string; cols: number; rows: number;
  onData: (data: Uint8Array) => void; onClose: (reason: string) => void; timeoutMs?: number;
}

export function openShell(o: ShellOptions): Promise<ShellChannel> {
  return new Promise((resolve, reject) => {
    const c = new Client(); let opened = false; let closed = false;
    const end = (reason: string) => { if (closed) return; closed = true; if (opened) o.onClose(reason); };
    c.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => o.password ?? '')));
    c.on('ready', () => c.shell({ term: 'xterm-256color', cols: o.cols, rows: o.rows }, (err, stream) => {
      if (err) { c.end(); reject(mapError(err, o.host, o.port)); return; }
      opened = true;
      const push = (d: Buffer) => o.onData(Uint8Array.from(d));
      stream.on('data', push); stream.stderr.on('data', push);
      stream.on('close', () => { c.end(); end('Sessão SSH encerrada.'); });
      resolve({
        monitor: createMonitor(c),
        write: (d) => { stream.write(typeof d === 'string' ? d : Buffer.from(d)); },
        resize: (cols, rows) => { stream.setWindow(rows, cols, 0, 0); },
        close: () => { c.end(); },
      });
    }));
    c.on('error', (err: Error) => { if (opened) end(`Erro SSH: ${err.message}`); else reject(mapError(err, o.host, o.port)); });
    c.on('close', () => { if (!opened) reject(new ProviderUnavailableError(`${o.host}:${o.port} fechou a conexão antes de abrir o terminal.`)); else end('Conexão SSH encerrada.'); });
    c.connect({
      host: o.host, port: o.port, username: o.username, readyTimeout: o.timeoutMs ?? 15000, keepaliveInterval: 15000, keepaliveCountMax: 4,
      ...(o.password !== undefined ? { password: o.password, tryKeyboard: true } : {}),
      ...(o.privateKey !== undefined ? { privateKey: o.privateKey, ...(o.passphrase ? { passphrase: o.passphrase } : {}) } : {}),
      hostVerifier: (k: Buffer | string) => sshFingerprint(asBuffer(k)) === o.pin,
    });
  });
}

export interface SftpOptions {
  host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string;
  pin: string; timeoutMs?: number;
}
export interface SftpFileInfo {
  name: string; path: string; kind: 'directory' | 'file' | 'symlink' | 'other';
  size: number; modifiedAt: string | null; permissions: string;
}
export interface SftpChannel {
  editText?(path: string): Promise<TextDocument>;
  readonly home: string;
  readonly readOnly?: boolean;
  list(path: string): Promise<SftpFileInfo[]>;
  mkdir(path: string): Promise<void>;
  rename(path: string, target: string): Promise<void>;
  remove(path: string, kind: 'file' | 'directory'): Promise<void>;
  exists(path: string): Promise<boolean>;
  upload(localPath: string, remotePath: string, overwrite?: boolean, onProgress?: (transferredBytes: number, totalBytes: number) => void): Promise<void>;
  download(remotePath: string, localPath: string, overwrite?: boolean, onProgress?: (transferredBytes: number, totalBytes: number) => void): Promise<void>;
  close(): void;
}

interface SftpAttrsLike { size?: number; mode?: number; mtime?: number }
interface SftpEntryLike { filename: string; attrs: SftpAttrsLike }
interface SftpLike {
  readdir(path: string, cb: (err: Error | undefined, list?: SftpEntryLike[]) => void): void;
  realpath(path: string, cb: (err: Error | undefined, resolved?: string) => void): void;
  mkdir(path: string, attrs: Record<string, never>, cb: (err: Error | undefined) => void): void;
  rename(oldPath: string, newPath: string, cb: (err: Error | undefined) => void): void;
  unlink(path: string, cb: (err: Error | undefined) => void): void;
  rmdir(path: string, cb: (err: Error | undefined) => void): void;
  stat(path: string, cb: (err: Error | undefined, stats?: SftpAttrsLike) => void): void;
  createReadStream(path: string): NodeJS.ReadableStream;
  createWriteStream(path: string, options?: { flags?: string }): NodeJS.WritableStream;
}

const modeType = (mode: number): SftpFileInfo['kind'] => {
  const type = mode & 0o170000;
  if (type === 0o040000) return 'directory';
  if (type === 0o120000) return 'symlink';
  if (type === 0o100000) return 'file';
  return 'other';
};
const safeRemotePath = (value: string): string => {
  if (!value || value.length > 4096 || value.includes('\0')) throw new ValidationError('Caminho remoto inválido.');
  return value;
};
const sftpCall = <T,>(start: (cb: (err: Error | undefined, value?: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => start((err, value) => err ? reject(err) : resolve(value as T)));
const sftpDone = (start: (cb: (err: Error | undefined) => void) => void): Promise<void> =>
  new Promise((resolve, reject) => start((err) => err ? reject(err) : resolve()));

/** Abre SFTP sobre SSH verificado por fingerprint; o segredo permanece no processo principal. */
export function openSftp(o: SftpOptions): Promise<SftpChannel> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      c.end();
      reject(new TimeoutError(`Tempo esgotado ao conectar a ${o.host}:${o.port}.`));
    }, o.timeoutMs ?? 15000);
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      c.end();
      reject(mapError(err, o.host, o.port));
    };
    c.on('error', (err: Error) => { if (!settled) fail(err); });
    c.on('close', () => { if (!settled) fail(new Error('A conexão foi encerrada antes de inicializar o SFTP.')); });
    c.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => finish(prompts.map(() => o.password ?? '')));
    c.on('ready', () => {
      c.sftp((err, raw) => {
        if (err || !raw) { fail(err ?? new Error('Não foi possível abrir o canal SFTP.')); return; }
        const sftp = raw as unknown as SftpLike;
        sftp.realpath('.', (pathErr, home) => {
          if (pathErr || !home) { fail(pathErr ?? new Error('O servidor não informou a pasta inicial.')); return; }
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const channel: SftpChannel = {
            home,
            editText: path => openText(raw as unknown as EditorTransport, safeRemotePath(path)),
            async list(path) {
              const target = safeRemotePath(path);
              const rows = await sftpCall<SftpEntryLike[]>((cb) => sftp.readdir(target, cb));
              return rows.filter((r) => r.filename !== '.' && r.filename !== '..').map((r) => {
                const m = r.attrs.mode ?? 0;
                const kind = modeType(m);
                return {
                  name: r.filename, path: posix.join(target, r.filename),
                  kind, size: Number(r.attrs.size ?? 0),
                  modifiedAt: r.attrs.mtime ? new Date(r.attrs.mtime * 1000).toISOString() : null,
                  permissions: r.attrs.mode === undefined ? '—' : (m & 0o777).toString(8).padStart(3, '0'),
                };
              }).sort((a, b) => (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
            },
            async mkdir(path) { await sftpDone((cb) => sftp.mkdir(safeRemotePath(path), {}, cb)); },
            async rename(path, target) { await sftpDone((cb) => sftp.rename(safeRemotePath(path), safeRemotePath(target), cb)); },
            async remove(path, kind) {
              const target = safeRemotePath(path);
              if (kind === 'directory') await sftpDone((cb) => sftp.rmdir(target, cb));
              else await sftpDone((cb) => sftp.unlink(target, cb));
            },
            async exists(path) {
              try { await sftpCall<SftpAttrsLike>((cb) => sftp.stat(safeRemotePath(path), cb)); return true; }
              catch (err) { if (/no such file|not found|does not exist/i.test((err as Error).message)) return false; throw err; }
            },
            async upload(localPath, remotePath, overwrite = false, onProgress) {
              const target = safeRemotePath(remotePath);
              const exists = await channel.exists(target);
              if (exists && !overwrite) throw new ValidationError(`O arquivo ${target.split('/').pop()} já existe no servidor. Renomeie ou confirme a substituição.`);
              const localInfo = await statLocal(localPath);
              if (!localInfo.isFile()) throw new ValidationError('Somente arquivos comuns podem ser enviados por SFTP.');
              const temporary = `${target}.ivm-upload-${randomUUID()}`;
              try {
                // Primeiro transfere para um nome temporário: uma interrupção não deixa um arquivo
                // incompleto com o nome definitivo no servidor.
                let transferred = 0;
                const source = createReadStream(localPath);
                source.on('data', (chunk) => { transferred += chunk.length; onProgress?.(transferred, localInfo.size); });
                await pipeline(source, sftp.createWriteStream(temporary, { flags: 'wx' }));
                if (exists && overwrite) await sftpDone((cb) => sftp.unlink(target, cb));
                await sftpDone((cb) => sftp.rename(temporary, target, cb));
              } catch (err) {
                await sftpDone((cb) => sftp.unlink(temporary, cb)).catch(() => undefined);
                throw err;
              }
            },
            async download(remotePath, localPath, overwrite = false, onProgress) {
              const sourcePath = safeRemotePath(remotePath);
              const remoteInfo = await sftpCall<SftpAttrsLike>((cb) => sftp.stat(sourcePath, cb));
              const totalBytes = Number(remoteInfo.size ?? 0);
              const temporary = `${localPath}.ivm-download-${randomUUID()}`;
              try {
                let transferred = 0;
                const source = sftp.createReadStream(sourcePath);
                source.on('data', (chunk) => { transferred += chunk.length; onProgress?.(transferred, totalBytes); });
                await pipeline(source, createWriteStream(temporary, { flags: 'wx' }));
                try { await renameLocal(temporary, localPath); }
                catch (err) {
                  if (!overwrite) throw err;
                  // Em plataformas onde rename não substitui o destino, só remove arquivo comum
                  // depois de a cópia temporária estar completa.
                  const current = await statLocal(localPath);
                  if (!current.isFile()) throw err;
                  await unlinkLocal(localPath);
                  await renameLocal(temporary, localPath);
                }
              } catch (err) {
                await unlinkLocal(temporary).catch(() => undefined);
                throw err;
              }
            },
            close() { c.end(); },
          };
          resolve(channel);
        });
      });
    });
    c.connect({
      host: o.host, port: o.port, username: o.username,
      readyTimeout: o.timeoutMs ?? 15000, keepaliveInterval: 15000, keepaliveCountMax: 4,
      ...(o.password !== undefined ? { password: o.password, tryKeyboard: true } : {}),
      ...(o.privateKey !== undefined ? { privateKey: o.privateKey, ...(o.passphrase ? { passphrase: o.passphrase } : {}) } : {}),
      hostVerifier: (k: Buffer | string) => sshFingerprint(asBuffer(k)) === o.pin,
    });
  });
}

export interface RemoteSystemInfo {
  hostname: string; operatingSystem: string; kernel: string; architecture: string; cpuModel: string;
  cpuCores: number | null; memoryTotalBytes: number | null; memoryAvailableBytes: number | null;
  rootTotalBytes: number | null; rootAvailableBytes: number | null; uptimeSeconds: number | null;
}
export type SshSystemInfoOptions = SftpOptions;

const SYSTEM_INFO_COMMAND = [
  'printf "hostname=%s\\n" "$(hostname 2>/dev/null || uname -n)"',
  'ivm_os="$(awk -F= \'$1=="PRETTY_NAME" {sub(/^[^=]*=/, ""); gsub(/^"/, ""); gsub(/"$/, ""); print; exit}\' /etc/os-release 2>/dev/null)"; [ -n "$ivm_os" ] || ivm_os="$(uname -s)"; printf "operating_system=%s\\n" "$ivm_os"',
  'printf "kernel=%s\\n" "$(uname -r)"',
  'printf "architecture=%s\\n" "$(uname -m)"',
  'ivm_cpu="$(awk -F: \'/model name|Hardware|Processor/ {gsub(/^[[:space:]]+/, "", $2); print $2; exit}\' /proc/cpuinfo 2>/dev/null)"; printf "cpu_model=%s\\n" "$ivm_cpu"',
  'printf "cpu_cores=%s\\n" "$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo 0)"',
  'printf "memory_total_kib=%s\\n" "$(awk \'/MemTotal:/ {print $2; exit}\' /proc/meminfo 2>/dev/null)"',
  'printf "memory_available_kib=%s\\n" "$(awk \'/MemAvailable:/ {print $2; exit}\' /proc/meminfo 2>/dev/null)"',
  'ivm_disk="$(df -Pk / 2>/dev/null | awk \'NR==2 {print $2 ":" $4}\')"; printf "root_disk_kib=%s\\n" "$ivm_disk"',
  'printf "uptime_seconds=%s\\n" "$(awk \'{printf "%d", $1}\' /proc/uptime 2>/dev/null)"',
].join('; ');

function windowsSystemInfoCommand(): string {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$os = Get-CimInstance Win32_OperatingSystem',
    '$cs = Get-CimInstance Win32_ComputerSystem',
    '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1',
    '$drive = $env:SystemDrive',
    '$disk = Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -eq $drive } | Select-Object -First 1',
    'Write-Output ("hostname=" + $env:COMPUTERNAME)',
    'Write-Output ("operating_system=" + $os.Caption)',
    'Write-Output ("kernel=" + $os.Version)',
    'Write-Output ("architecture=" + $env:PROCESSOR_ARCHITECTURE)',
    'Write-Output ("cpu_model=" + $cpu.Name)',
    'Write-Output ("cpu_cores=" + [Environment]::ProcessorCount)',
    'Write-Output ("memory_total_kib=" + [math]::Round($cs.TotalPhysicalMemory / 1KB))',
    'Write-Output ("memory_available_kib=" + [math]::Round($os.FreePhysicalMemory))',
    'Write-Output ("root_disk_kib=" + [math]::Round($disk.Size / 1KB) + ":" + [math]::Round($disk.FreeSpace / 1KB))',
    'Write-Output ("uptime_seconds=" + [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalSeconds))',
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded;
}

export function parseRemoteSystemInfo(output: string, fallbackHost: string): RemoteSystemInfo {
  const values: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) values[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  const number = (value: string | undefined): number | null => {
    if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const bytes = (value: string | undefined): number | null => {
    const parsed = number(value);
    return parsed === null ? null : Math.round(parsed * 1024);
  };
  const disk = (values['root_disk_kib'] ?? '').split(':');
  if (!values['hostname'] && !values['operating_system']) {
    throw new ProviderUnavailableError('O servidor não retornou informações válidas do sistema.');
  }
  return {
    hostname: values['hostname'] || fallbackHost,
    operatingSystem: values['operating_system'] || 'Não identificado',
    kernel: values['kernel'] || '—',
    architecture: values['architecture'] || '—',
    cpuModel: values['cpu_model'] || 'Não identificado',
    cpuCores: number(values['cpu_cores']),
    memoryTotalBytes: bytes(values['memory_total_kib']),
    memoryAvailableBytes: bytes(values['memory_available_kib']),
    rootTotalBytes: bytes(disk[0]),
    rootAvailableBytes: bytes(disk[1]),
    uptimeSeconds: number(values['uptime_seconds']),
  };
}

/** Executa somente comandos fixos de leitura, validando a fingerprint SSH já confiada. */
export function readSystemInfo(o: SshSystemInfoOptions): Promise<RemoteSystemInfo> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const finish = (error: Error | null, info?: RemoteSystemInfo) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.end();
      if (error) reject(error);
      else if (info) resolve(info);
      else reject(new ProviderUnavailableError('O servidor não retornou informações.'));
    };
    const timeout = setTimeout(() => finish(new TimeoutError('Tempo esgotado ao consultar ' + o.host + ':' + o.port + '.')), o.timeoutMs ?? 15000);
    client.on('error', (error: Error) => finish(mapError(error, o.host, o.port)));
    client.on('close', () => {
      if (!settled) finish(new ProviderUnavailableError('A conexão foi encerrada durante a consulta.'));
    });
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, callback) => callback(prompts.map(() => o.password ?? '')));
    const execute = (command: string): Promise<{ code: number; stdout: string; stderr: string }> => new Promise((done) => {
      client.exec(command, (error, stream) => {
        if (error || !stream) {
          done({ code: -1, stdout: '', stderr: error?.message ?? 'Canal remoto indisponível.' });
          return;
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString('utf8')).slice(0, 65536); });
        stream.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(0, 4096); });
        stream.on('close', (code: number | null) => done({ code: code ?? -1, stdout, stderr }));
        stream.on('error', (cause: Error) => done({ code: -1, stdout, stderr: stderr + '\\n' + cause.message }));
      });
    });
    client.on('ready', () => {
      void (async () => {
        try {
          const probe = await execute('uname -s');
          const unixLike = probe.code === 0 && /linux|darwin|freebsd|openbsd|netbsd/i.test(probe.stdout.trim());
          const result = await execute(unixLike ? SYSTEM_INFO_COMMAND : windowsSystemInfoCommand());
          if (result.code !== 0 && !result.stdout.trim()) {
            finish(new ProviderUnavailableError(result.stderr.trim() || 'Não foi possível obter os dados do sistema remoto.'));
            return;
          }
          finish(null, parseRemoteSystemInfo(result.stdout, o.host));
        } catch (cause) {
          finish(cause instanceof Error ? cause : new ProviderUnavailableError('Falha ao consultar o sistema remoto.'));
        }
      })();
    });
    client.connect({
      host: o.host, port: o.port, username: o.username, readyTimeout: o.timeoutMs ?? 15000,
      keepaliveInterval: 15000, keepaliveCountMax: 2,
      ...(o.password !== undefined ? { password: o.password, tryKeyboard: true } : {}),
      ...(o.privateKey !== undefined ? { privateKey: o.privateKey, ...(o.passphrase ? { passphrase: o.passphrase } : {}) } : {}),
      hostVerifier: (key: Buffer | string) => sshFingerprint(asBuffer(key)) === o.pin,
    });
  });
}

export function runDocker(o: SshSystemInfoOptions, action: unknown, id: unknown, replicas?: unknown, spec?: unknown) {
  const input = managementInput(action, id, spec);
  const command = input ? "python3 -I -c '" + dockerManager.replaceAll("'", "'\"'\"'") + "'" : dockerCommand(action, id, replicas);
  return new Promise<{ rows: string[][]; logs: string }>((resolve, reject) => {
    const client = new Client();
    let done = false;
    const finish = (err?: Error, output = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.destroy();
      if (err) { reject(err); return; }
      try {
        if (input || action === 'logs' || action === 'serviceLogs' || (typeof action === 'string' && action.startsWith('inspect'))) resolve({ rows: [], logs: output });
        else if (action === 'scale' || action === 'start' || action === 'stop' || action === 'restart' || action === 'removeImage' || action === 'removeVolume' || action === 'removeNetwork') resolve({ rows: [], logs: '' });
        else resolve({ rows: dockerRows(output), logs: '' });
      } catch (error) { reject(error); }
    };
    const timer = setTimeout(() => finish(new TimeoutError('Tempo esgotado. Atualize a lista antes de repetir a operação.')), action === 'backupContainer' || action === 'backupHost' || action === 'backupService' ? 7200000 : input ? 300000 : 45000);
    client.on('error', (e: Error) => finish(mapError(e, o.host, o.port)));
    client.on('close', () => finish(new ProviderUnavailableError('Conexão Docker encerrada. Atualize a lista.')));
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, callback) => callback(prompts.map(() => o.password ?? '')));
    client.on('ready', () => client.exec(command, (err, stream) => {
      if (err || !stream) return finish(new ProviderUnavailableError('Canal SSH indisponível.'));
      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = '';
      stream.on('data', (data: Buffer) => {
        size += data.length;
        if (size > 2097152) { finish(new ValidationError('A resposta Docker ultrapassou 2 MiB.')); return; }
        chunks.push(data);
      });
      stream.stderr.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(0, 2048); });
      stream.on('error', () => finish(new ProviderUnavailableError('Falha no canal SSH do Docker.')));
      stream.on('close', (code: number | null) => {
        if (code === 0) return finish(undefined, Buffer.concat(chunks).toString('utf8'));
        if (input) return finish(new ProviderUnavailableError(code === 127 ? 'Instale Python 3 no servidor.' :
          managementErrors[code ?? -1] ?? 'Não foi possível concluir. Confira Python 3.8+, Docker e permissões no servidor.'));
        const message = code === 42 ? 'Tarefa do Swarm. Gerencie o serviço responsável.'
          : code === 127 ? 'Docker CLI não encontrado no servidor.'
          : /permission denied/i.test(stderr) ? 'O usuário SSH não tem acesso ao Docker.'
          : /swarm manager/i.test(stderr) ? 'Selecione um nó gerente do Swarm.'
          : 'Falha no Docker. Confira o serviço, as permissões e o estado do container.';
        finish(new ProviderUnavailableError(message));
      });
      if (input) stream.end(input);
    }));
    client.connect({
      host: o.host, port: o.port, username: o.username, readyTimeout: 12000,
      ...(o.password !== undefined ? { password: o.password, tryKeyboard: true } : {}),
      ...(o.privateKey ? { privateKey: o.privateKey, passphrase: o.passphrase } : {}),
      hostVerifier: (key: Buffer | string) => sshFingerprint(asBuffer(key)) === o.pin,
    });
  });
}

export { openDockerFiles } from './docker-files';
export { validateDockerStorage } from './docker-storage';
