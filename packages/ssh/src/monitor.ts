import type { Client } from 'ssh2';

// Canal exec separado do PTY. O renderer nunca define comandos ou argumentos.
const FAST_COMMAND = String.raw`
export LC_ALL=C
test -r /proc/stat && test -r /proc/net/dev && test -r /proc/uptime || exit 1
if IFS= read -r server_name < /proc/sys/kernel/hostname; then
  printf 'hostname %s\n' "$server_name"
else
  printf 'hostname %s\n' "$(hostname 2>/dev/null || uname -n)"
fi
awk '
FILENAME=="/proc/stat" && $1=="cpu" {
  for(i=2;i<=9;i++) total+=$i
  printf "cpu %.0f %.0f\n", total, $5+$6
  nextfile
}
$1=="MemTotal:" {ram=$2}
$1=="MemAvailable:" {avail=$2}
FILENAME=="/proc/uptime" {print "up", $1}
FILENAME=="/proc/net/route" && $2=="00000000" && (!nic || $7+0<metric) {nic=$1;metric=$7+0}
FILENAME=="/proc/net/dev" && $1 ~ /:$/ && $1!="lo:" {
  sub(/:$/,"",$1)
  if(!dev || $1==nic) {dev=$1;rx=$2;tx=$10}
}
END {
  if(ram>0 && avail!="") print "ram",ram,avail
  if(dev!="") print "net",dev,rx,tx
}' /proc/stat /proc/meminfo /proc/uptime /proc/net/route /proc/net/dev 2>/dev/null
`.trim();
export const MONITOR_COMMAND = FAST_COMMAND + '\n' + String.raw`
df -Pk / /boot 2>/dev/null | awk '$NF=="/" || $NF=="/boot" {sub(/%$/,"",$(NF-1));print $NF,$(NF-1)}'
id -un 2>/dev/null | awk 'NR==1 {print "user",$1}'
if command -v who >/dev/null 2>&1; then who 2>/dev/null | awk -v u="$(id -un)" '$1==u {n++} END {print "sessions",n+0}'; fi
`.trim();

function numberOf(value?: string) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

export function parseSample(text: string) {
  const fields = new Map<string, string[]>();
  for (const line of text.trim().split(/\r?\n/)) {
    const [key, ...args] = line.trim().split(/\s+/);
    if (key) fields.set(key, args);
  }
  const val = (key: string, i = 0) => numberOf(fields.get(key)?.[i]);
  const total = val('cpu'), idle = val('cpu', 1), uptime = val('up');
  if (total === null || idle === null || total < idle || uptime === null) return null;
  const ram = val('ram'), available = val('ram', 1);
  const percent = (key: string) => { const n = val(key); return n !== null && n <= 100 ? n : null; };
  const label = (key: string) => fields.get(key)?.[0]?.replace(/[^a-zA-Z0-9_@.$-]/g, '').slice(0, 64) || null;
  return {
    hostname: label('hostname'), total, idle, uptime, rx: val('net', 1), tx: val('net', 2), nic: label('net'),
    memory: ram && available !== null && available <= ram ? { used: (ram - available) * 1024, total: ram * 1024 } : null,
    root: percent('/'), boot: percent('/boot'), user: label('user'), sessions: val('sessions'),
  };
}

type Sample = NonNullable<ReturnType<typeof parseSample>>;
export function metrics(now: Sample, last?: Sample) {
  const delta = last ? now.total - last.total : 0;
  const idle = last ? now.idle - last.idle : 0;
  const seconds = last ? now.uptime - last.uptime : 0;
  const fresh = seconds > 0 && seconds <= 15;
  const rate = (key: 'rx' | 'tx') => {
    const a = last?.[key], b = now[key];
    return fresh && now.nic && now.nic === last?.nic && a != null && b !== null && b >= a
      ? Math.round((b - a) / seconds) : null;
  };
  return {
    cpu: fresh && delta > 0 && idle >= 0 && idle <= delta ? Math.round(100 * (delta - idle) / delta) : null,
    hostname: now.hostname, down: rate('rx'), up: rate('tx'), nic: now.nic, memory: now.memory, uptime: Math.floor(now.uptime),
    root: now.root, boot: now.boot, user: now.user, sessions: now.sessions,
  };
}
export type MonitorSnapshot = ReturnType<typeof metrics>;

function collect(client: Client, full: boolean): Promise<Sample | null> {
  return new Promise((resolve) => {
    let done = false, data = '';
    let close: (() => void) | undefined;
    const finish = (sample: Sample | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(sample);
      if (!sample) close?.();
    };
    const timer = setTimeout(() => finish(null), 5000);
    try {
      client.exec(full ? MONITOR_COMMAND : FAST_COMMAND, (error, channel) => {
        if (error) return finish(null);
        channel.on('error', () => finish(null));
        if (done) { channel.close(); return; }
        close = () => { channel.close(); };
        channel.stderr.resume();
        channel.on('data', (chunk: Buffer) => {
          if (done) return;
          if (data.length + chunk.length > 8192) return finish(null);
          data += chunk.toString('utf8');
        });
        channel.once('close', () => { close = undefined; finish(parseSample(data)); });
      });
    } catch { finish(null); }
  });
}

// Uma coleta por vez e amostras independentes para cada transporte autenticado.
export function createMonitor(client: Client) {
  let last: Sample | undefined;
  let next = 0, detailsAt = 0;
  let current: Promise<MonitorSnapshot | null> | undefined;
  return () => {
    const started = performance.now();
    if (current && started < next) return current;
    next = Infinity;
    // Disco e logins mudam devagar. As amostras rápidas leem somente /proc.
    const full = !last || started >= detailsAt;
    current = collect(client, full).then(sample => {
      if (sample && last && !full) {
        sample.root = last.root;
        sample.boot = last.boot;
        sample.user = last.user;
        sample.sessions = last.sessions;
      }
      if (sample && full) detailsAt = started + 10000;
      const result = sample ? metrics(sample, last) : null;
      last = sample ?? undefined;
      next = result ? started + 900 : performance.now() + 4500;
      return result;
    });
    return current;
  };
}
