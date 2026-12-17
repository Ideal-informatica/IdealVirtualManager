import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'out', 'dist', '.git'].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !full.includes(join('esxi', 'src', 'testing'))) out.push(full);
  }
  return out;
}
const files = [...sources(join(ROOT, 'apps')), ...sources(join(ROOT, 'packages'))];
const grep = (re: RegExp) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f));

describe('varredura estática das regras do CLAUDE.md', () => {
  it('encontra arquivos-fonte (a varredura não está vazia)', () => { expect(files.length).toBeGreaterThan(20); });

  it('não desativa validação TLS globalmente', () => {
    expect(grep(/NODE_TLS_REJECT_UNAUTHORIZED|ignore-certificate-errors|ignoreCertificateErrors|setCertificateVerifyProc/)).toEqual([]);
    expect(grep(/['"]certificate-error['"]/)).toEqual([]);
  });
  it('rejectUnauthorized:false só existe nos dois arquivos de TLS controlados, e o de conexão exige o pin', () => {
    const allowed = ['packages/security/src/cert-probe.ts', 'packages/security/src/pinned-connect.ts'];
    expect(grep(/rejectUnauthorized\s*:\s*false/).sort()).toEqual(allowed);
    expect(readFileSync(join(ROOT, allowed[1]!), 'utf8')).toMatch(/evaluateTrust\(/);
    const probe = readFileSync(join(ROOT, allowed[0]!), 'utf8');
    expect(/\.(write|end)\(/.test(probe)).toBe(false); // a sonda nunca envia dados
  });
  it('provedor ESXi só abre conexões via connectPinned (nunca https.request direto)', () => {
    const esxi = files.filter((f) => f.includes(join('providers', 'esxi', 'src')) && !f.includes('testing'));
    expect(esxi.length).toBeGreaterThan(2);
    expect(esxi.filter((f) => /from 'node:https'|from 'https'/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))).toEqual([]);
    expect(readFileSync(join(ROOT, 'packages/providers/esxi/src/vim-client.ts'), 'utf8')).toMatch(/connectPinned\(/);
  });
  it('não usa shell:true nem exec com string', () => {
    expect(grep(/shell\s*:\s*true/)).toEqual([]);
    // db.exec (SQLite) é permitido; exec/execSync de child_process não.
    expect(grep(/import\s*\{[^}]*\bexec(Sync)?\b[^}]*\}\s*from\s*'(node:)?child_process'/)).toEqual([]);
  });
  it('não enfraquece o isolamento do Electron', () => {
    expect(grep(/nodeIntegration\s*:\s*true|contextIsolation\s*:\s*false|webSecurity\s*:\s*false|sandbox\s*:\s*false|enableRemoteModule/)).toEqual([]);
  });
  it('serviço local não abre sockets/portas (sem HTTP; só IPC)', () => {
    const svc = files.filter((f) => f.includes(join('apps', 'service')));
    expect(svc.length).toBeGreaterThan(0);
    const offenders = svc.filter((f) => /node:(http|https|net|dgram|tls)'|\.listen\(|createServer/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('renderer não importa Node nem Electron', () => {
    const r = files.filter((f) => f.includes(join('desktop', 'src', 'renderer')));
    expect(r.length).toBeGreaterThan(5);
    expect(r.filter((f) => /from 'node:|from 'electron'|require\(/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('preload expõe somente a API tipada, sem ipcRenderer cru', () => {
    const src = readFileSync(join(ROOT, 'apps/desktop/src/preload/index.ts'), 'utf8');
    expect(src).toContain("exposeInMainWorld('ivm', api)");
    expect(src.match(/exposeInMainWorld/g)).toHaveLength(1);
    expect(/exposeInMainWorld\([^)]*ipcRenderer/.test(src)).toBe(false);
  });
  it('banco e cofre não são versionados', () => {
    const gi = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(gi).toMatch(/\.env/); expect(gi).toMatch(/\*\.sqlite/);
  });
});
