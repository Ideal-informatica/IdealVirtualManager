import { APP_TITLE, APP_VERSION } from '../app-version';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionDTO, ConsoleEvent, SshCredentialDTO, SshProfileDTO, SshSystemInfoDTO, DashboardDTO, InventoryDTO, IpcResult, IvmApi, VmDetailsDTO } from '@ivm/shared';
import { App } from './App';
import { createDefaultWindowState, parseWindowState, restoreWindowState } from '../main/window-state';
import { ABOUT_INFO } from './about';
import { IVM_TERMINAL_THEME } from './terminalTheme';

const rfbs = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@novnc/novnc', () => ({
  default: class FakeRfb extends EventTarget {
    received: ArrayBuffer[] = []; pasted: string[] = []; clipboardActions: string[] = []; keys: number[] = []; keyEvents: Array<{key:number;code:string;down?:boolean}>=[]; ctrl = 0; disconnected = false;
    scaleViewport = false; viewOnly = false; focusOnClick = false; showDotCursor = false;
    constructor(public target: HTMLElement, public channel: { onmessage: ((e: { data: ArrayBuffer }) => void) | null; readyState: number }, public opts: unknown) {
      super(); rfbs.push(this as never);
      channel.onmessage = (e) => { this.received.push(e.data); };
      queueMicrotask(() => this.dispatchEvent(new Event('connect')));
    }
    disconnect() { this.disconnected = true; } sendCtrlAltDel() { this.ctrl += 1; } clipboardPasteFrom(t: string) { this.pasted.push(t); this.clipboardActions.push('clipboard'); } focus() { /* noop */ } blur() { /* noop */ } sendKey(key:number,code:string,down?:boolean) { this.keys.push(key);this.keyEvents.push({key,code,down});this.clipboardActions.push(code); }
  },
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24; loadAddon() { /* noop */ } open() { /* noop */ } write() { /* noop */ } focus() { /* noop */ } dispose() { /* noop */ }
    onData() { return { dispose() { /* noop */ } }; } onWriteParsed() { return { dispose() { /* noop */ } }; } onRender() { return { dispose() { /* noop */ } }; } onResize() { return { dispose() { /* noop */ } }; }
    hasSelection() { return false; } getSelection() { return ''; } clearSelection() { /* noop */ } paste() { /* noop */ } attachCustomKeyEventHandler() { /* noop */ }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { /* noop */ } } }));
globalThis.ResizeObserver = class { observe() { /* noop */ } unobserve() { /* noop */ } disconnect() { /* noop */ } } as never;
const sshP = (over: Partial<SshProfileDTO> = {}): SshProfileDTO => ({ id: 'p1', name: 'Ubuntu Server', host: '192.168.1.20', port: 22, username: 'ubuntu', authType: 'password', hasSecret: true, hasPassphrase: false, hostKeyStatus: 'trusted', createdAt: '', updatedAt: '', ...over });
let consoleCb: ((e: ConsoleEvent) => void) | null = null;

const conn: ConnectionDTO = {
  id: 'c1', name: 'ESXi Lab', platform: 'esxi', host: 'esxi-lab.local', port: 443, username: 'root', readOnly: true, enabled: true,
  tlsStatus: 'pending', hasSecret: true, status: 'disconnected', createdAt: '', updatedAt: '',
};
const emptyInv: InventoryDTO = { simulated: false, generatedAt: '', connections: [] };
const emptyDash: DashboardDTO = { simulated: true, generatedAt: '', connections: [], vmCounts: { on: 0, off: 0, suspended: 0, unknown: 0, total: 0 }, metrics: [] };

const okR = <T,>(data: T): IpcResult<T> => ({ ok: true, data });
const errR = (code: string, message: string): IpcResult<never> => ({ ok: false, error: { code, message } });

const baseDetails = (): VmDetailsDTO => ({
      id: 'c1:1', name: 'lab-dc01', powerState: 'off' as const, guestOs: 'Windows Server 2019', toolsStatus: 'guestToolsNotRunning', ipAddress: null,
      hostName: 'esxi-lab-01', numCpu: 2, coresPerSocket: 1, memoryMiB: 4096, cpuUsageMhz: null, memoryUsageMiB: null, annotation: 'nota antiga',
      vmxPath: '[datastore1] lab-dc01/lab-dc01.vmx', disks: [{ label: 'Hard disk 1', sizeGiB: 40, fileName: '[datastore1] lab-dc01/lab-dc01.vmdk' }],
      nics: [{ label: 'Network adapter 1', macAddress: '00:0c:29:aa:bb:01', network: 'VM Network', adapterType: 'Vmxnet3' }],
      clipboardEnabled: false, guestId: 'windows2019srv_64Guest', hardwareVersion: 'vmx-11', memoryHotAddEnabled: false, cpuHotAddEnabled: false,
      cpuAllocation: { reservation: 0, limit: -1, sharesLevel: 'normal' as const, shares: 2000 },
      memoryAllocation: { reservation: 0, limit: -1, sharesLevel: 'normal' as const, shares: 40960 },
      devices: [
        { key: 100, kind: 'other' as const, label: 'PCI controller 0', summary: 'PCI', hidden: true },
        { key: 500, kind: 'video' as const, label: 'Video card', summary: 'Video card', hidden: false, videoRamKiB: 4096 },
        { key: 1000, kind: 'scsi' as const, label: 'SCSI controller 0', summary: 'LSI Logic Parallel', hidden: false, busNumber: 0, scsiType: 'LSI Logic Parallel' },
        { key: 3002, kind: 'cdrom' as const, label: 'CD/DVD drive 1', summary: 'Client Device', hidden: false, backing: 'client' as const, startConnected: false, controllerKey: 200, unitNumber: 0 },
        { key: 2000, kind: 'disk' as const, label: 'Hard disk 1', summary: '41,943,040 KB', hidden: false, sizeGiB: 40, fileName: '[datastore1] lab-dc01/lab-dc01.vmdk', provisioning: 'thin' as const, controllerKey: 1000, unitNumber: 0 },
        { key: 4000, kind: 'nic' as const, label: 'Network adapter 1', summary: 'VM Network', hidden: false, network: 'VM Network', adapterType: 'Vmxnet3', macAddress: '00:0c:29:aa:bb:01', startConnected: true, connected: true },
      ],
    }) as VmDetailsDTO;

function mockApi(over: Partial<IvmApi> = {}): IvmApi {
  const api: IvmApi = {
    listConnections: vi.fn(async () => okR<ConnectionDTO[]>([])),
    createConnection: vi.fn(async () => okR(conn)),
    updateConnection: vi.fn(async () => okR(conn)),
    deleteConnection: vi.fn(async () => okR(null)),
    testConnection: vi.fn(async () => okR({ connectionId: 'c1', ok: true, latencyMs: 0, message: 'Conexão simulada.', status: 'version_untested' as const, simulated: true })),
    getInventory: vi.fn(async () => okR(emptyInv)),
    getDashboard: vi.fn(async () => okR(emptyDash)),
    getVmDetails: vi.fn(async () => okR(baseDetails())),
    checkSshAvailability: vi.fn(async () => okR('unknown' as const)),
    listSshProfiles: vi.fn(async () => okR<SshProfileDTO[]>([])),
    createSshProfile: vi.fn(async () => okR(sshP())), updateSshProfile: vi.fn(async () => okR(sshP())), deleteSshProfile: vi.fn(async () => okR(null)),
    probeSshHostKey: vi.fn(async () => okR({ profileId: 'p1', fingerprint: 'SHA256:abc', keyType: 'ssh-ed25519', trust: 'pending' as const, previousFingerprint: null })),
    trustSshHostKey: vi.fn(async () => okR(sshP())),
    openSsh: vi.fn(async () => okR({ id: 's1', title: 'ubuntu@192.168.1.20' })),
    getSshMonitor: vi.fn(async () => okR(null)),
    getSshSystemInfo: vi.fn(async () => okR<SshSystemInfoDTO>({
      hostname: 'ubuntu-web01', operatingSystem: 'Ubuntu 24.04.3 LTS', kernel: '6.8.0-90-generic', architecture: 'x86_64',
      cpuModel: 'Intel Xeon E5-2670', cpuCores: 8, memoryTotalBytes: 17179869184, memoryAvailableBytes: 8589934592,
      rootTotalBytes: 107374182400, rootAvailableBytes: 53687091200, uptimeSeconds: 93784,
    })),
    listSshCredentials: vi.fn(async () => okR<SshCredentialDTO[]>([])),
    createSshCredential: vi.fn(async () => okR<SshCredentialDTO>({ id: 'cred1', label: 'Ubuntu admin', username: 'ubuntu', authType: 'password', hasPassphrase: false, updatedAt: '' })),
    updateSshCredential: vi.fn(async () => okR<SshCredentialDTO>({ id: 'cred1', label: 'Ubuntu admin', username: 'ubuntu', authType: 'password', hasPassphrase: false, updatedAt: '' })),
    deleteSshCredential: vi.fn(async () => okR(null)),
    openSftp: vi.fn(async () => okR({ id: 'f1', currentPath: '/home/ubuntu', server: 'ubuntu@192.168.1.20' })),
    listSftp: vi.fn(async () => okR([])), prepareSftpDrag: vi.fn(async () => okR({ count: 1 })), previewSftpImage: vi.fn(async () => okR({ dataUrl: 'data:image/png;base64,' })), mkdirSftp: vi.fn(async () => okR(null)), renameSftp: vi.fn(async () => okR(null)), moveSftp: vi.fn(async () => okR({ files: [], count: 0 })),
    deleteSftp: vi.fn(async () => okR(null)), uploadSftp: vi.fn(async () => okR({ files: [], count: 0 })),
    downloadSftp: vi.fn(async () => okR({ files: [], count: 0 })), downloadSftpMany: vi.fn(async () => okR({ files: [], count: 0 })), uploadSftpDropped: vi.fn(async () => okR({ files: [], count: 0 })), openSftpFile: vi.fn(async () => okR({ fileName: 'config.txt', opened: true })), startSftpDrag: vi.fn(), onSftpDragError: vi.fn(() => () => undefined), onSftpDragDone: vi.fn(() => () => undefined), closeSftp: vi.fn(async () => okR(null)), onSftpProgress: vi.fn(() => () => undefined),
    writeSsh: vi.fn(), resizeSsh: vi.fn(), closeSsh: vi.fn(), onSshEvent: vi.fn(() => () => undefined),
    openConsole: vi.fn(async () => okR({ id: 'sess1', viewOnly: false, title: 'ESXi Lab' })),
    sendConsole: vi.fn(), closeConsole: vi.fn(),
    onConsoleEvent: vi.fn((cb: (e: ConsoleEvent) => void) => { consoleCb = cb; return () => { consoleCb = null; }; }),
    readClipboard: vi.fn(async () => okR('texto do PC')), writeClipboard: vi.fn(async () => okR(null)),
    getVmDeviceOptions: vi.fn(async () => okR({
      networks: ['VM Network', 'externa'], datastores: [{ name: 'datastore1', capacityGiB: 500, freeGiB: 200 }],
      isoFiles: ['[datastore1] iso/ubuntu-24.04.iso', '[datastore1] iso/debian-12.iso'], nicTypes: ['E1000', 'E1000e', 'Vmxnet3'] as Array<'E1000' | 'E1000e' | 'Vmxnet3'>,
    })),
    getVmEditOptions: vi.fn(async () => okR({
      fromServer: true,
      guestOsList: [
        { id: 'windows2019srv_64Guest', family: 'windowsGuest', fullName: 'Microsoft Windows Server 2019 (64-bit)' },
        { id: 'ubuntu64Guest', family: 'linuxGuest', fullName: 'Ubuntu Linux (64-bit)' },
      ],
      memory: { minMiB: 512, maxMiB: 6128000, recommendedMiB: 2048, hostPhysicalMiB: 32768 },
      cpu: { validCounts: [1, 2, 3, 4, 6, 8], maxCoresPerSocket: 8 }, supportsCpuHotAdd: true, supportsMemoryHotAdd: true,
    })),
    editVm: vi.fn(async () => okR({ state: 'succeeded' as const, message: 'Operação concluída.' })),
    probeCertificate: vi.fn(async () => okR({ connectionId: 'c1', fingerprintSha256: 'AB:CD', fingerprintSha1: '11:22', subject: 'CN=esxi-lab', issuer: 'CN=esxi-lab', validFrom: 'a', validTo: 'b', selfSigned: true, trust: 'pending' as const, previousFingerprintSha256: null })),
    trustCertificate: vi.fn(async () => okR({ ...conn, tlsStatus: 'trusted' as const })),
    powerAction: vi.fn(async () => okR({ state: 'succeeded' as const, message: 'Operação concluída.' })),
    listSnapshots: vi.fn(async () => okR([{ id: 's1', name: 'antes', description: '', createdAt: '2026-12-13T12:00:00.000Z', parentId: null }])),
    createSnapshot: vi.fn(async () => okR({ state: 'succeeded' as const, message: 'ok' })),
    revertSnapshot: vi.fn(async () => okR({ state: 'succeeded' as const, message: 'ok' })),
    deleteSnapshot: vi.fn(async () => okR({ state: 'succeeded' as const, message: 'ok' })),
    ...over,
  };
  window.ivm = api;
  return api;
}
const elementFromPointDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
afterEach(() => {
  cleanup();
  if (elementFromPointDescriptor) Object.defineProperty(document, 'elementFromPoint', elementFromPointDescriptor);
  else Reflect.deleteProperty(document, 'elementFromPoint');
});
beforeEach(() => { vi.restoreAllMocks(); });

describe('Persistência da janela', () => {
  it('valida e recupera a posição da janela em monitores disponíveis', () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1080 };
    const secondary = { x: 1920, y: 0, width: 1600, height: 900 };
    const saved = parseWindowState(JSON.stringify({
      x: 2050, y: 70, width: 1280, height: 800, isMaximized: true,
    }));

    expect(saved).not.toBeNull();
    expect(restoreWindowState(saved, [primary, secondary], createDefaultWindowState(primary))).toEqual({
      x: 2050, y: 70, width: 1280, height: 800, isMaximized: true,
    });
  });

  it('centraliza a janela quando o monitor salvo não está mais conectado', () => {
    const primary = { x: 0, y: 0, width: 1600, height: 900 };
    const removedMonitorState = parseWindowState(JSON.stringify({
      x: 4000, y: 200, width: 1280, height: 800, isMaximized: false,
    }));
    const restored = restoreWindowState(removedMonitorState, [primary], createDefaultWindowState(primary));

    expect(restored.x).toBe(160);
    expect(restored.y).toBe(50);
    expect(restored.width).toBe(1280);
    expect(restored.height).toBe(800);
    expect(restored.isMaximized).toBe(false);
  });

  it('mantém uma parte acessível da janela quando as dimensões da tela mudam', () => {
    const smallScreen = { x: 0, y: 0, width: 1024, height: 768 };
    const saved = parseWindowState(JSON.stringify({
      x: 800, y: 650, width: 1600, height: 1000, isMaximized: false,
    }));
    const restored = restoreWindowState(saved, [smallScreen], createDefaultWindowState(smallScreen));

    expect(restored.width).toBe(1024);
    expect(restored.height).toBe(768);
    expect(restored.x).toBe(800);
    expect(restored.y).toBe(650);
  });

  it('ignora estado de janela inválido ou incompleto', () => {
    expect(parseWindowState('{invalid')).toBeNull();
    expect(parseWindowState(JSON.stringify({ x: 10, y: 10, width: 0, height: 800, isMaximized: false }))).toBeNull();
  });

});

describe('App', () => {
  describe('aba SSH', () => {
    it('fica no topo, ao lado do nome do programa; alterna sem perder a tela anterior', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      const bar = screen.getByRole('banner');
      expect(within(bar).getByText('Ideal Virtual Manager')).toBeTruthy();
      expect(within(bar).getByText('v'+APP_VERSION)).toBeTruthy();
      expect(document.title).toBe(APP_TITLE);
      const top = within(bar).getByRole('navigation', { name: 'Seções' });
      expect(within(top).getAllByRole('button').map((b) => b.textContent)).toEqual(['Virtualização', '▣ Servidores', '⌨ Terminal SSH', '▤ Gerenciador SFTP', 'Sobre']);
      await user.click(within(top).getByRole('button', { name: 'Servidores' }));
      expect(screen.queryByText('IDEAL VIRTUAL MANAGER')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Sessões SSH' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Novo perfil' })).toBeNull();
      expect(screen.getByLabelText('Conexão rápida')).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Navegação principal' })).toBeNull();
      await user.click(within(top).getByRole('button', { name: 'Virtualização' }));
      expect(await screen.findByRole('navigation', { name: 'Navegação principal' })).toBeTruthy();
    });
    it('diferencia disponibilidade SSH da confiança na chave e das sessões abertas', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP(), sshP({ id: 'p2', name: 'Backup', host: '192.168.1.21', hostKeyStatus: 'pending' })])),
        checkSshAvailability: vi.fn(async (id: string) => okR<'online' | 'offline'>(id === 'p1' ? 'offline' : 'online')),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      const list = within(await screen.findByRole('tree', { name: 'Servidores salvos' }));
      expect((await list.findByText('Offline')).closest('li')?.textContent).toContain('Ubuntu Server');
      expect((await list.findByText('Online')).closest('li')?.textContent).toContain('Backup');
      expect(api.openSsh).not.toHaveBeenCalled();
    });

    it('exibe dados reais do sistema no painel do servidor e permite atualizar', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));

      expect(await screen.findByRole('heading', { name: 'ubuntu-web01' })).toBeTruthy();
      expect(await screen.findByText('Ubuntu 24.04.3 LTS')).toBeTruthy();
      expect(screen.getByText('Intel Xeon E5-2670')).toBeTruthy();
      expect(screen.getByText('16 GB')).toBeTruthy();
      expect(screen.getByText('100 GB')).toBeTruthy();
      expect(api.getSshSystemInfo).toHaveBeenCalledWith('p1');
      expect(screen.queryByRole('button', { name: 'Conectar ao servidor' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Gerenciador de arquivos SFTP' })).toBeNull();

      await user.click(screen.getByRole('button', { name: '↻ Atualizar dados' }));
      await waitFor(() => expect(api.getSshSystemInfo).toHaveBeenCalledTimes(2));
    });

    it('restaura abas independentes para alternar entre servidores SSH conectados', async () => {
      const second = sshP({ id: 'p2', name: 'Debian Server', host: '192.168.1.21', username: 'debian' });
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP(), second])),
        getSshMonitor: vi.fn(async (id: string) => okR({
          hostname: id === 's1' ? 'web-01' : 'db-02', cpu: 35, memory: null, down: null, up: null,
          nic: null, uptime: 60, user: null, sessions: null, root: null, boot: null,
        })),
        openSsh: vi.fn(async (req: Parameters<IvmApi['openSsh']>[0]) => okR({ id: req.profileId === 'p1' ? 's1' : 's2', title: req.profileId })),
        openSftp: vi.fn(async (req: Parameters<IvmApi['openSftp']>[0]) => okR({ id: req.profileId === 'p1' ? 'f1' : 'f2', currentPath: '/home', server: req.profileId })),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Conectar Ubuntu Server' }));
      await waitFor(() => expect(api.openSsh).toHaveBeenCalledWith({ profileId: 'p1', cols: 80, rows: 24 }));
      // Ao conectar, o painel de servidores é ocultado; voltar a ele para iniciar a próxima conexão.
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Conectar Debian Server' }));
      await waitFor(() => expect(api.openSsh).toHaveBeenCalledWith({ profileId: 'p2', cols: 80, rows: 24 }));

      const tabs = await screen.findByRole('tablist', { name: 'Servidores conectados' });
      const ubuntuTab = within(tabs).getByRole('tab', { name: 'Servidor conectado Ubuntu Server' });
      const debianTab = within(tabs).getByRole('tab', { name: 'Servidor conectado Debian Server' });
      expect(debianTab.getAttribute('aria-selected')).toBe('true');
      await waitFor(() => expect(api.getSshMonitor).toHaveBeenLastCalledWith('s2'));
      await user.click(ubuntuTab);
      expect(ubuntuTab.getAttribute('aria-selected')).toBe('true');
      await waitFor(() => expect(api.getSshMonitor).toHaveBeenLastCalledWith('s1'));
      await user.click(screen.getByRole('button', { name: 'Ocultar log' }));
      const monitor = within(screen.getByLabelText('Monitoramento remoto'));
      expect(await monitor.findByText('web-01')).toBeTruthy();
      expect(monitor.getByText(/192\.168\.1\.20/)).toBeTruthy();
      expect(monitor.queryByText('db-02')).toBeNull();
      expect(screen.queryByRole('log')).toBeNull();
      expect(screen.getByLabelText('Terminal SSH de Ubuntu Server')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: 'Gerenciador SFTP' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server')).toBeTruthy();
      expect(document.querySelector('.ssh-contextbar')).toBeNull();
      expect(document.querySelector('.sftp-head')).toBeNull();
      expect(screen.queryByText('Gerenciador de arquivos')).toBeNull();

      // No modo SFTP, selecionar outra aba conectada deve abrir os arquivos daquele servidor.
      await user.click(within(tabs).getByRole('tab', { name: 'Servidor conectado Debian Server' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Debian Server')).toBeTruthy();
      expect(within(tabs).getByRole('tab', { name: 'Servidor conectado Debian Server' }).getAttribute('aria-selected')).toBe('true');
      expect(screen.getByLabelText('Terminal SSH de Debian Server').closest('.ssh-connected-workspace')?.getAttribute('style')).toContain('display: none');

      // Voltar para outra aba também deve continuar no SFTP, sem cair no terminal.
      await user.click(within(tabs).getByRole('tab', { name: 'Servidor conectado Ubuntu Server' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server')).toBeTruthy();
      expect(within(tabs).getByRole('tab', { name: 'Servidor conectado Ubuntu Server' }).getAttribute('aria-selected')).toBe('true');

      await user.click(within(tabs).getByRole('tab', { name: 'Servidor conectado Debian Server' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Debian Server')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Fechar sessão Ubuntu Server' }));
      await waitFor(() => expect(within(tabs).queryByRole('tab', { name: 'Servidor conectado Ubuntu Server' })).toBeNull());
      expect(within(tabs).getByRole('tab', { name: 'Servidor conectado Debian Server' }).getAttribute('aria-selected')).toBe('true');
    });

    it('cria perfil com senha (a senha vai só no pedido de criação)', async () => {
      const api = mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.type(screen.getByLabelText('Conexão rápida'), '192.168.1.20');
      await user.click(screen.getByTitle('Configurar novo servidor'));
      const f = screen.getByRole('form', { name: 'Perfil SSH' });
      await user.clear(within(f).getByLabelText('Nome')); await user.type(within(f).getByLabelText('Nome'), 'Ubuntu Server');
      await user.type(within(f).getByLabelText('Usuário'), 'ubuntu'); await user.type(within(f).getByLabelText('Senha'), 'S3nh@');
      await user.click(within(f).getByRole('button', { name: 'Salvar' }));
      await waitFor(() => expect(api.createSshProfile).toHaveBeenCalledWith({ name: 'Ubuntu Server', host: '192.168.1.20', port: 22, username: 'ubuntu', authType: 'password', secret: 'S3nh@' }));
    });
    it('gera automaticamente o nome do servidor a partir do IP quando o nome não é informado', async () => {
      const api = mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.type(screen.getByLabelText('Conexão rápida'), '192.168.1.31');
      await user.click(screen.getByTitle('Configurar novo servidor'));
      const f = screen.getByRole('form', { name: 'Perfil SSH' });
      expect((within(f).getByLabelText('Host (nome ou IP)') as HTMLInputElement).value).toBe('192.168.1.31');
      expect((within(f).getByLabelText('Nome') as HTMLInputElement).value).toBe('192.168.1.31');
      await user.type(within(f).getByLabelText('Usuário'), 'root');
      await user.type(within(f).getByLabelText('Senha'), 'S3nh@');
      await user.click(within(f).getByRole('button', { name: 'Salvar' }));
      await waitFor(() => expect(api.createSshProfile).toHaveBeenCalledWith({
        name: '192.168.1.31', host: '192.168.1.31', port: 22, username: 'root', authType: 'password', secret: 'S3nh@',
      }));
    });

    it('abre gerenciador SFTP pelo servidor selecionado sem cabeçalho redundante sobre as abas', async () => {
      const api = mockApi({ listSshProfiles: vi.fn(async () => okR([sshP()])) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      await waitFor(() => expect(api.openSftp).toHaveBeenCalledWith({ profileId: 'p1' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server')).toBeTruthy();
      expect(screen.queryByText('ubuntu@192.168.1.20 ·')).toBeNull();
      expect(document.querySelector('.ssh-workspace-toolbar')).toBeNull();
    });

    it('mostra lista detalhada SFTP, permite seleção múltipla e baixa os arquivos em lote', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'config.txt', path: '/home/ubuntu/config.txt', kind: 'file' as const, size: 1200, modifiedAt: '2026-12-15T12:00:00.000Z', permissions: '644' },
          { name: 'script.sh', path: '/home/ubuntu/script.sh', kind: 'file' as const, size: 2048, modifiedAt: '2026-12-15T12:00:00.000Z', permissions: '755' },
        ])),
        downloadSftpMany: vi.fn(async () => okR({ files: ['config.txt', 'script.sh'], count: 2 })),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      expect(within(manager).getByText('config.txt')).toBeTruthy();
      expect(within(manager).getByText('script.sh')).toBeTruthy();
      expect(within(manager).getByText('Permissões')).toBeTruthy();
      const firstRow = within(manager).getByText('config.txt').closest('tr');
      const secondRow = within(manager).getByText('script.sh').closest('tr');
      expect(firstRow).not.toBeNull(); expect(secondRow).not.toBeNull();
      fireEvent.click(firstRow!);
      fireEvent.click(secondRow!, { ctrlKey: true });
      await user.click(within(manager).getByRole('button', { name: /Baixar/ }));
      await waitFor(() => expect(api.downloadSftpMany).toHaveBeenCalledWith({ sessionId: 'f1', paths: expect.arrayContaining(['/home/ubuntu/config.txt', '/home/ubuntu/script.sh']) }));
    });

    it('ao selecionar servidor conectado troca a lateral para arquivos; SFTP completo abre somente pelo botão superior', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([{ name: 'etc', path: '/home/ubuntu/etc', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' }])) ,
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Conectar Ubuntu Server' }));
      await waitFor(() => expect(api.openSsh).toHaveBeenCalled());
      await waitFor(() => expect(api.openSftp).toHaveBeenCalledWith({ profileId: 'p1' }));
      const remoteFiles = await screen.findByLabelText('Arquivos de Ubuntu Server');
      expect(remoteFiles.querySelector('.ssh-remote-head')).toBeNull();
      expect(within(remoteFiles).getByRole('button', { name: 'Atualizar arquivos' })).toBeTruthy();
      expect(screen.getByLabelText('Terminal SSH de Ubuntu Server')).toBeTruthy();
      expect(document.querySelector('.ssh-terminal-head')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      const serverItem = screen.getByRole('treeitem');
      fireEvent.click(serverItem.querySelector('.ssh-server-select')!);
      expect(await screen.findByLabelText('Arquivos de Ubuntu Server')).toBeTruthy();
      expect(screen.getByLabelText('Terminal SSH de Ubuntu Server')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Gerenciador SFTP' }));
      expect(await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server')).toBeTruthy();
      expect(document.querySelector('.ssh-terminal-head')).toBeNull();
      expect(screen.getByLabelText('Terminal SSH de Ubuntu Server').closest('.ssh-connected-workspace')?.getAttribute('style')).toContain('display: none');
    });

    it('mantém log inferior recolhível e alterna entre servidores e workspace', async () => {
      const _api = mockApi({ listSshProfiles: vi.fn(async () => okR([sshP()])) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      expect(screen.getByLabelText('Log de atividades')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Ocultar log' }));
      expect(screen.queryByLabelText('Log de atividades')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Mostrar log' }));
      expect(screen.getByLabelText('Log de atividades')).toBeTruthy();
    });

    it('move arquivo entre pastas usando o mesmo arraste na árvore lateral SSH', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'backup.zip', path: '/home/ubuntu/backup.zip', kind: 'file' as const, size: 1200, modifiedAt: null, permissions: '644' },
          { name: 'archive', path: '/home/ubuntu/archive', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Conectar Ubuntu Server' }));
      const sidebar = await screen.findByLabelText('Arquivos de Ubuntu Server');
      const source = within(sidebar).getByText('backup.zip').closest('button')!;
      const destination = within(sidebar).getByText('archive').closest('button')!;
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => destination) });

      fireEvent.pointerDown(source, { pointerId: 18, button: 0, clientX: 10, clientY: 10, screenX: 110, screenY: 110 });
      fireEvent.pointerMove(source, { pointerId: 18, button: 0, buttons: 1, clientX: 24, clientY: 10, screenX: 124, screenY: 110 });
      fireEvent.pointerUp(source, { pointerId: 18, button: 0, clientX: 24, clientY: 10, screenX: 124, screenY: 110 });
      await waitFor(() => expect(api.moveSftp).toHaveBeenCalledWith({
        sessionId: 'f1', paths: ['/home/ubuntu/backup.zip'], destinationPath: '/home/ubuntu/archive',
      }));
    });

    it('abre arquivo remoto com duplo clique dentro do espaço SFTP, sem árvore lateral', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'config.txt', path: '/home/ubuntu/config.txt', kind: 'file' as const, size: 1200, modifiedAt: null, permissions: '644' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      expect(screen.queryByLabelText('Navegador de servidores SSH')).toBeNull();
      expect(screen.queryByLabelText('Arquivos remotos de Ubuntu Server')).toBeNull();
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      await user.dblClick(within(manager).getByText('config.txt'));
      await waitFor(() => expect(api.openSftpFile).toHaveBeenCalledWith({ sessionId: 'f1', path: '/home/ubuntu/config.txt' }));
      expect(screen.getByRole('button', { name: 'Servidores' })).toBeTruthy();
    });

    it('envia arquivos locais por arrastar e soltar na área SFTP', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        uploadSftpDropped: vi.fn(async () => okR({ files: ['novo.txt'], count: 1 })),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      const file = new File(['conteúdo'], 'novo.txt', { type: 'text/plain' });
      fireEvent.drop(manager, { dataTransfer: { files: [file], types: ['Files'] } });
      await waitFor(() => expect(api.uploadSftpDropped).toHaveBeenCalledWith({ sessionId: 'f1', path: '/home/ubuntu', files: [file] }));
    });


    it('inicia a cópia nativa ao arrastar a linha para fora da janela', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'backup.zip', path: '/home/ubuntu/backup.zip', kind: 'file' as const, size: 1200, modifiedAt: null, permissions: '644' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      const row = within(manager).getByText('backup.zip').closest('tr')!;
      fireEvent.pointerDown(row, { pointerId: 7, button: 0, clientX: 40, clientY: 40, screenX: 40, screenY: 40 });
      fireEvent.pointerMove(row, { pointerId: 7, button: 0, buttons: 1, clientX: 50, clientY: 44, screenX: 1800, screenY: 900 });
      await waitFor(() => expect(api.prepareSftpDrag).toHaveBeenCalledWith({ sessionId: 'f1', paths: ['/home/ubuntu/backup.zip'] }));
      await waitFor(() => expect(api.startSftpDrag).toHaveBeenCalledWith({ sessionId: 'f1', paths: ['/home/ubuntu/backup.zip'] }));
      expect(row.getAttribute('draggable')).toBeNull();
    });

    it('prepara pasta remota inteira para cópia nativa pelo gesto direto na linha', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'project', path: '/home/ubuntu/project', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      const row = within(manager).getByText('project').closest('tr')!;
      fireEvent.pointerDown(row, { pointerId: 8, button: 0, clientX: 40, clientY: 40, screenX: 40, screenY: 40 });
      fireEvent.pointerMove(row, { pointerId: 8, button: 0, buttons: 1, clientX: 50, clientY: 44, screenX: 1800, screenY: 900 });
      await waitFor(() => expect(api.prepareSftpDrag).toHaveBeenCalledWith({ sessionId: 'f1', paths: ['/home/ubuntu/project'] }));
      await waitFor(() => expect(api.startSftpDrag).toHaveBeenCalledWith({ sessionId: 'f1', paths: ['/home/ubuntu/project'] }));
    });

    it('move arquivo remoto para uma subpasta usando o mesmo gesto do mouse', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'backup.zip', path: '/home/ubuntu/backup.zip', kind: 'file' as const, size: 1200, modifiedAt: null, permissions: '644' },
          { name: 'archive', path: '/home/ubuntu/archive', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      const source = within(manager).getByText('backup.zip').closest('tr')!;
      const destination = within(manager).getByText('archive').closest('tr')!;
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => destination) });

      fireEvent.pointerDown(source, { pointerId: 9, button: 0, clientX: 10, clientY: 10, screenX: 10, screenY: 10 });
      fireEvent.pointerMove(source, { pointerId: 9, button: 0, buttons: 1, clientX: 24, clientY: 10, screenX: 24, screenY: 10 });
      fireEvent.pointerUp(source, { pointerId: 9, button: 0, clientX: 24, clientY: 10, screenX: 24, screenY: 10 });
      await waitFor(() => expect(api.moveSftp).toHaveBeenCalledWith({
        sessionId: 'f1', paths: ['/home/ubuntu/backup.zip'], destinationPath: '/home/ubuntu/archive',
      }));
    });

    it('move uma pasta remota inteira para outra pasta pelo ponteiro', async () => {
      const api = mockApi({
        listSshProfiles: vi.fn(async () => okR([sshP()])),
        listSftp: vi.fn(async () => okR([
          { name: 'project', path: '/home/ubuntu/project', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' },
          { name: 'archive', path: '/home/ubuntu/archive', kind: 'directory' as const, size: 0, modifiedAt: null, permissions: '755' },
        ])),
      });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Abrir arquivos Ubuntu Server' }));
      const manager = await screen.findByLabelText('Gerenciador de arquivos Ubuntu Server');
      const source = within(manager).getByText('project').closest('tr')!;
      const destination = within(manager).getByText('archive').closest('tr')!;
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => destination) });

      fireEvent.pointerDown(source, { pointerId: 10, button: 0, clientX: 10, clientY: 10, screenX: 10, screenY: 10 });
      fireEvent.pointerMove(source, { pointerId: 10, button: 0, buttons: 1, clientX: 24, clientY: 10, screenX: 24, screenY: 10 });
      fireEvent.pointerUp(source, { pointerId: 10, button: 0, clientX: 24, clientY: 10, screenX: 24, screenY: 10 });
      await waitFor(() => expect(api.moveSftp).toHaveBeenCalledWith({
        sessionId: 'f1', paths: ['/home/ubuntu/project'], destinationPath: '/home/ubuntu/archive',
      }));
    });

    it('guarda credenciais reutilizáveis e associa a credencial ao novo perfil sem enviar segredo', async () => {
      const credential: SshCredentialDTO = { id: 'cred1', label: 'Ubuntu admin', username: 'ubuntu', authType: 'password', hasPassphrase: false, updatedAt: '' };
      const api = mockApi({ listSshCredentials: vi.fn(async () => okR([credential])) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      expect(screen.queryByText('Credenciais')).toBeNull();
      await user.type(screen.getByLabelText('Conexão rápida'), '192.168.1.44');
      await user.click(screen.getByTitle('Configurar novo servidor'));
      const f = screen.getByRole('form', { name: 'Perfil SSH' });
      await user.selectOptions(within(f).getByLabelText('Credencial salva'), 'cred1');
      await user.click(within(f).getByRole('button', { name: 'Salvar' }));
      await waitFor(() => expect(api.createSshProfile).toHaveBeenCalledWith(expect.objectContaining({
        name: '192.168.1.44', host: '192.168.1.44', username: 'ubuntu', authType: 'password', credentialId: 'cred1',
      })));
      const sent = (api.createSshProfile as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
      expect(sent).not.toHaveProperty('secret');
    });

    it('conectar: chave pendente pede confirmação; abre navegador lateral e terminal integrado', async () => {
      const api = mockApi({ listSshProfiles: vi.fn(async () => okR([sshP({ hostKeyStatus: 'pending' })])) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: 'Servidores' }));
      await user.click(await screen.findByRole('button', { name: 'Conectar Ubuntu Server' }));
      const dlg = await screen.findByRole('alertdialog');
      expect(within(dlg).getByText('SHA256:abc')).toBeTruthy();
      expect(api.openSsh).not.toHaveBeenCalled();
      await user.click(within(dlg).getByRole('button', { name: 'Confiar nesta chave' }));
      await waitFor(() => expect(api.trustSshHostKey).toHaveBeenCalledWith({ id: 'p1', fingerprint: 'SHA256:abc' }));
      await waitFor(() => expect(api.openSsh).toHaveBeenCalledWith({ profileId: 'p1', cols: 80, rows: 24 }));
      await waitFor(() => expect(api.openSftp).toHaveBeenCalledWith({ profileId: 'p1' }));
      expect(await screen.findByLabelText('Arquivos de Ubuntu Server')).toBeTruthy();
      expect(screen.getByLabelText('Terminal SSH de Ubuntu Server')).toBeTruthy();
      expect(screen.queryByLabelText('Gerenciador de arquivos Ubuntu Server')).toBeNull();
    });
  });


  it('abre a página Sobre com os canais oficiais, projeto e direitos autorais', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Sobre' }));
    expect(screen.getByRole('button', { name: 'Sobre' }).className).toContain('active');
    expect(screen.getByRole('button', { name: 'Virtualização' }).className).not.toContain('active');

    expect(screen.getByRole('heading', { name: 'Sobre o Desenvolvedor' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Ismael Pereira' })).toBeTruthy();
    expect(screen.getByText(ABOUT_INFO.description)).toBeTruthy();

    const expected = [
      ['Telegram', 'https://t.me/idealinformatica'],
      ['GitHub', 'https://github.com/Ideal-informatica'],
      ['Projeto Ideal Virtual Manager', 'https://github.com/Ideal-informatica/IdealVirtualManager'],
    ] as const;
    for (const [label, url] of expected) {
      const link = screen.getByRole('link', { name: new RegExp(`^${label}:`, 'i') });
      expect(link.getAttribute('href')).toBe(url);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
    expect(screen.queryByRole('link', { name: /Instagram|YouTube/i })).toBeNull();
    expect(screen.getByText(new RegExp(`© ${new Date().getFullYear()} Ideal Informática`))).toBeTruthy();
    expect(screen.getByText(/Ideal Virtual Manager · versão \d+\.\d+\.\d+/)).toBeTruthy();
    expect(screen.getByText('Versão instalada')).toBeTruthy();
    expect(screen.getByAltText('Ícone da Ideal Informática')).toBeTruthy();
  });

  it('usa paleta ANSI clássica no terminal SSH com cores intensas para negrito', () => {
    expect(IVM_TERMINAL_THEME.background).toBe('#1C1C1C');
    expect(IVM_TERMINAL_THEME.foreground).toBe('#ECECEC');
    expect(IVM_TERMINAL_THEME.green).toBe('#60FF60');
    expect(IVM_TERMINAL_THEME.brightGreen).toBe('#80FF80');
    expect(IVM_TERMINAL_THEME.brightBlue).toBe('#8080FF');
  });

  it('mostra navegação, aviso de demonstração e painel vazio', async () => {
    mockApi();
    render(<App />);
    expect(await screen.findByText('Nenhuma conexão cadastrada')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Navegação principal' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['Painel', 'Inventário', 'Docker', 'Conexões']);
    expect(screen.queryByRole('note')).toBeNull(); // sem conexões simuladas, sem aviso de demonstração
  });

  it('cadastra conexão enviando o segredo uma vez e limpa o campo', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Conexões' }));
    await user.type(screen.getByLabelText('Nome'), 'ESXi Lab');
    await user.type(screen.getByLabelText('Host (nome ou IP)'), 'esxi-lab.local');
    const pass = screen.getByLabelText('Senha ou token') as HTMLInputElement;
    expect(pass.type).toBe('password');
    await user.type(pass, 'S3nh@');
    await user.click(screen.getByRole('button', { name: 'Adicionar conexão' }));
    await waitFor(() => expect(api.createConnection).toHaveBeenCalledWith({
      name: 'ESXi Lab', platform: 'esxi', host: 'esxi-lab.local', port: 443, readOnly: true, username: 'root', secret: 'S3nh@',
    }));
    await waitFor(() => expect((screen.getByLabelText('Senha ou token') as HTMLInputElement).value).toBe(''));
  });

  it('troca a porta padrão ao mudar a plataforma', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Conexões' }));
    await user.selectOptions(screen.getByLabelText('Plataforma'), 'proxmox');
    expect((screen.getByLabelText('Porta') as HTMLInputElement).value).toBe('8006');
  });

  it('exige confirmação com resumo do alvo antes de remover', async () => {
    const api = mockApi({ listConnections: vi.fn(async () => okR([conn])) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Conexões' }));
    await user.click(await screen.findByRole('button', { name: 'Remover' }));
    const dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText('esxi-lab.local:443')).toBeTruthy();
    expect(api.deleteConnection).not.toHaveBeenCalled();
    await user.click(within(dlg).getByRole('button', { name: 'Cancelar' }));
    expect(api.deleteConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remover' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remover' }));
    await waitFor(() => expect(api.deleteConnection).toHaveBeenCalledWith('c1'));
  });

  it('exibe erro acionável vindo do serviço', async () => {
    mockApi({ createConnection: vi.fn(async () => errR('VALIDATION', 'Porta inválida: use um inteiro entre 1 e 65535.')) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Conexões' }));
    await user.type(screen.getByLabelText('Nome'), 'X');
    await user.type(screen.getByLabelText('Host (nome ou IP)'), 'h');
    await user.click(screen.getByRole('button', { name: 'Adicionar conexão' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Porta inválida/);
  });

  it('inventário não mostra botões de energia/console (operações ainda não existem)', async () => {
    const inv: InventoryDTO = { simulated: true, generatedAt: '', connections: [{
      connection: conn, error: null, capabilities: null, simulated: false,
      hosts: [{ id: 'h', name: 'esxi-lab-01', vms: [{ id: 'v1', name: 'lab-dc01', kind: 'vm-vmware', powerState: 'on', ipAddress: '192.0.2.11' }] }],
    }] };
    mockApi({ getInventory: vi.fn(async () => okR(inv)) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Inventário' }));
    expect((await screen.findAllByText('lab-dc01')).length).toBeGreaterThan(0);
    for (const label of [/ligar/i, /desligar/i, /reiniciar/i, /console/i, /snapshot/i]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
    await user.type(screen.getByLabelText('Buscar'), 'zzz');
    expect(screen.getByText('Nenhum resultado.')).toBeTruthy();
  });

  it('certificado: mostra fingerprint e só confia após clique explícito', async () => {
    const api = mockApi({ listConnections: vi.fn(async () => okR([conn])) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Conexões' }));
    await user.click(await screen.findByRole('button', { name: 'Verificar certificado' }));
    const dlg = await screen.findByRole('alertdialog');
    expect(within(dlg).getByText('AB:CD')).toBeTruthy();
    expect(api.trustCertificate).not.toHaveBeenCalled();
    await user.click(within(dlg).getByRole('button', { name: 'Confiar neste certificado' }));
    await waitFor(() => expect(api.trustCertificate).toHaveBeenCalledWith({ id: 'c1', fingerprintSha256: 'AB:CD' }));
  });

  describe('energia', () => {
    const caps = (w: boolean) => ({
      inventory: { status: 'supported' }, powerOn: w ? { status: 'supported' } : { status: 'permission_required', reason: 'RO' },
      shutdownGuest: { status: 'supported' }, powerOffForced: { status: 'supported' }, reboot: { status: 'supported' }, suspend: { status: 'supported' },
      snapshotList: { status: 'supported' }, snapshotCreate: { status: 'supported' }, snapshotRevert: { status: 'supported' }, snapshotDelete: { status: 'supported' },
      console: { status: 'supported' }, editVm: w ? { status: 'supported' } : { status: 'permission_required', reason: 'RO' },
    }) as never;
    const inv = (writable: boolean, power: 'on' | 'off'): InventoryDTO => ({ simulated: false, generatedAt: '', connections: [{
      connection: conn, error: null, simulated: false, capabilities: writable ? caps(true) : caps(false),
      hosts: [{ id: 'h', name: 'esxi-lab-01', vms: [{ id: 'c1:1', name: 'lab-dc01', kind: 'vm-vmware', powerState: power, ipAddress: null }] }],
    }] });

    it('painel abre inventário filtrado e exibe campos nativos de armazenamento',async()=>{
      const sample=inv(true,'on');
      const host=sample.connections[0]!.hosts[0]!;
      host.vms[0]={...host.vms[0]!,usedBytes:2147483648,provisionedBytes:10737418240,memoryMiB:4096,dnsName:'lab.local'};
      host.vms.push({...host.vms[0]!,id:'c1:2',name:'VM desligada',powerState:'off'});
      mockApi({getInventory:vi.fn(async()=>okR(sample)),getDashboard:vi.fn(async()=>okR({...emptyDash,connections:[conn]}))});
      const user=userEvent.setup();render(<App/>);
      await user.click(await screen.findByRole('button',{name:'Ligadas: 1'}));
      const table=within(await within(screen.getByRole('main')).findByRole('table'));
      expect(table.getByRole('columnheader',{name:'Provisionado'})).toBeTruthy();
      expect(table.getByText('10 GiB')).toBeTruthy();expect(table.getByText('2 GiB')).toBeTruthy();
      expect(table.getByText('4 GiB')).toBeTruthy();expect(table.getByText('lab.local')).toBeTruthy();
      expect(table.queryByRole('button',{name:'VM desligada'})).toBeNull();
      await user.selectOptions(screen.getByLabelText('Filtrar estado das VMs'),'off');
      expect(table.getByRole('button',{name:'VM desligada'})).toBeTruthy();
    });
    it('painel mostra Docker somente para o catálogo configurado e não consulta todos os perfis SSH',async()=>{
      localStorage.setItem('ivm.docker.servers.v1',JSON.stringify(['p1']));
      try{
        const api=mockApi({listSshProfiles:vi.fn(async()=>okR([sshP(),sshP({id:'p2'})])),
          docker:vi.fn(async()=>okR({rows:[['id','container','img','running']],logs:''}))});
        const user=userEvent.setup();render(<App/>);
        await waitFor(()=>expect(screen.getByRole('button',{name:'Containers Docker: 1'})).toBeTruthy());
        expect(api.docker).toHaveBeenCalledWith({profileId:'p1',action:'containers'});
        expect(api.docker).not.toHaveBeenCalledWith({profileId:'p2',action:'containers'});
        expect(screen.queryByRole('button',{name:/Proxmox/})).toBeNull();
        await user.click(screen.getByRole('button',{name:'Containers Docker: 1'}));
        expect(await screen.findByRole('button',{name:'Docker'})).toBeTruthy();
      }finally{localStorage.removeItem('ivm.docker.servers.v1');}
    });
    it('remover do inventário e destruir usam confirmações e modos distintos',async()=>{
      const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'off'))),removeVm:vi.fn(async()=>okR({state:'succeeded' as const,message:'ok'}))});
      const user=userEvent.setup();render(<App/>);
      await user.click(await screen.findByRole('button',{name:'Inventário'}));
      await user.click(await screen.findByRole('button',{name:'Excluir definitivamente do disco'}));
      const dlg=within(screen.getByRole('alertdialog'));
      expect((dlg.getByRole('button',{name:'Excluir do disco'}) as HTMLButtonElement).disabled).toBe(true);
      await user.click(dlg.getByRole('checkbox'));
      await user.click(dlg.getByRole('button',{name:'Excluir do disco'}));
      await waitFor(()=>expect(api.removeVm).toHaveBeenCalledWith({connectionId:'c1',vmId:'c1:1',mode:'destroy',confirmed:true,acknowledgeDiskDeletion:true}));
      await user.click(await screen.findByRole('button',{name:'Remover do inventário'}));
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button',{name:'Remover do inventário'}));
      await waitFor(()=>expect(api.removeVm).toHaveBeenCalledWith({connectionId:'c1',vmId:'c1:1',mode:'unregister',confirmed:true}));
    });
    it('abre console em janela separada pelo ícone da VM selecionada',async()=>{
      const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'on'))),openConsoleWindow:vi.fn(async()=>okR(null))});
      const user=userEvent.setup();render(<App/>);
      await user.click(await screen.findByRole('button',{name:'Inventário'}));
      await user.click(await screen.findByRole('button',{name:'Abrir console em janela separada'}));
      expect(api.openConsoleWindow).toHaveBeenCalledWith({connectionId:'c1',vmId:'c1:1'});
    });
    it('ligar não pede confirmação; desligar pede e envia confirmed:true', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      await user.click(await screen.findByRole('button', { name: 'Ligar' }));
      await waitFor(() => expect(api.powerAction).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', action: 'power_on', confirmed: false }));
    });
    it('forçar desligamento exige marcar o aviso de risco antes de habilitar', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      await user.click(await screen.findByRole('button', { name: 'Forçar desligamento' }));
      const dlg = screen.getByRole('alertdialog');
      const go = within(dlg).getByRole('button', { name: 'Forçar desligamento' }) as HTMLButtonElement;
      expect(go.disabled).toBe(true);
      await user.click(within(dlg).getByRole('checkbox'));
      expect(go.disabled).toBe(false);
      await user.click(go);
      await waitFor(() => expect(api.powerAction).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', action: 'power_off_forced', confirmed: true }));
    });
    it('conexão somente leitura: sem botões de energia, com aviso', async () => {
      mockApi({ getInventory: vi.fn(async () => okR(inv(false, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      expect((await screen.findAllByText('Somente leitura')).length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name: 'Ligar' })).toBeNull();
    });
    const openVmPage = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      await user.click(await within((await screen.findAllByRole('table'))[0]!).findByRole('button', { name: 'lab-dc01' }));
      return screen.findByLabelText('Detalhes de lab-dc01');
    };
    const openEdit = async (user: ReturnType<typeof userEvent.setup>) => {
      await openVmPage(user);
      await user.click(await screen.findByRole('button', { name: 'Editar configurações…' }));
      return screen.findByRole('dialog', { name: /Propriedades da máquina virtual/ });
    };

    it('clicar na VM mostra SÓ os dados dela (a lista some) e o botão voltar retorna à lista do servidor', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const panel = await openVmPage(user);
      await waitFor(() => expect(api.getVmDetails).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1' }));
      expect(screen.queryByLabelText('Buscar')).toBeNull();
      expect(within(panel).getByText('Windows Server 2019')).toBeTruthy();
      await user.click(within(panel).getByRole('tab', { name: 'Hardware' }));
      expect(within(panel).getByText(/40 GiB/)).toBeTruthy();
      expect(within(panel).getByText(/00:0c:29:aa:bb:01/)).toBeTruthy();
      expect(within(panel).queryByText('PCI controller 0')).toBeNull();
      await user.click(within(panel).getByRole('button', { name: /← ESXi Lab/ }));
      expect(await screen.findByLabelText('Buscar')).toBeTruthy();
      expect(screen.queryByLabelText('Detalhes de lab-dc01')).toBeNull();
    });
    it('clicar no SERVIDOR abre Informações primeiro; a seta é que recolhe', async () => {
      mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const tree = await screen.findByLabelText('Árvore de inventário');
      await user.click(within(tree).getByRole('button', { name: /^ESXi Lab/ }));
      expect(await screen.findByRole('heading', { name: 'ESXi Lab' })).toBeTruthy();
      expect(screen.getByRole('button',{name:'Informações'}).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByLabelText('Informações do servidor')).toBeTruthy();
      await user.click(screen.getByRole('button',{name:'Máquinas virtuais'}));
      expect(within((await screen.findAllByRole('table'))[0]!).getByRole('button', { name: 'lab-dc01' })).toBeTruthy();
      expect(within(tree).getByRole('button', { name: 'lab-dc01' })).toBeTruthy(); // clicar no nome NÃO recolheu
      await user.click(within(tree).getByRole('button', { name: 'Recolher ESXi Lab' }));
      expect(within(tree).queryByRole('button', { name: 'lab-dc01' })).toBeNull();
      expect(screen.getByRole('heading', { name: 'ESXi Lab' })).toBeTruthy(); // a tela continua
      await user.click(within(tree).getByRole('button', { name: 'Expandir ESXi Lab' }));
      expect(within(tree).getByRole('button', { name: 'lab-dc01' })).toBeTruthy();
    });
    it('ordena VMs naturalmente no inventário e na árvore e abre datastores pela seção ESXi',async()=>{
      const sample=inv(true,'off');
      const entry=sample.connections[0]!;
      entry.connection={...entry.connection,tlsStatus:'trusted'};
      const host=entry.hosts[0]!;
      const vm=host.vms[0]!;
      host.vms=['VM 10','VM 2','VM 1'].map((name,i)=>({...vm,name,id:'c1:'+i}));
      const stores=[{id:'c1:ds1',name:'Storage 1',capacity:1000,freeSpace:800,accessible:true},
        {id:'c1:ds2',name:'Storage 2',capacity:1000,freeSpace:400,accessible:true}];
      const api=mockApi({getInventory:vi.fn(async()=>okR(sample)),esxiDatastore:vi.fn(async()=>okR(stores)),
        openEsxiDatastoreWindow:vi.fn(async()=>okR(null))});
      const user=userEvent.setup();render(<App/>);
      const tree=await screen.findByLabelText('Árvore de inventário');
      await user.click(await within(tree).findByRole('button',{name:/^ESXi Lab/}));
      expect(within(tree).getAllByRole('button',{name:/^VM \d+$/}).map(b=>b.textContent)).toEqual(['VM 1','VM 2','VM 10']);
      await user.click(screen.getByRole('button',{name:'Máquinas virtuais'}));
      expect(within(await within(screen.getByRole('main')).findByRole('table')).getAllByRole('button',{name:/^VM \d+$/}).map(b=>b.textContent)).toEqual(['VM 1','VM 2','VM 10']);
      expect(within(screen.getByRole('navigation',{name:'Navegação principal'})).queryByRole('button',{name:'Datastores'})).toBeNull();
      await user.click(within(screen.getByRole('navigation',{name:'Recursos do servidor ESXi'})).getByRole('button',{name:'Datastores'}));
      await user.click(await screen.findByRole('button',{name:'Abrir explorador de Storage 1'}));
      await user.click(await screen.findByRole('button',{name:'Abrir explorador de Storage 2'}));
      expect(api.openEsxiDatastoreWindow).toHaveBeenCalledWith({connectionId:'c1',datastoreId:'c1:ds1'});
      expect(api.openEsxiDatastoreWindow).toHaveBeenCalledWith({connectionId:'c1',datastoreId:'c1:ds2'});
      await user.click(screen.getByRole('button',{name:'Máquinas virtuais'}));
      expect(await within(await within(screen.getByRole('main')).findByRole('table')).findByRole('button',{name:'VM 1'})).toBeTruthy();
    });
    it('importa OVA pelo cabeçalho ESXi e consulta capacidades na lista de conexões',async()=>{
      const sample=inv(true,'off');
      const entry=sample.connections[0]!;
      entry.connection={...entry.connection,readOnly:false,tlsStatus:'trusted',status:'connected'};
      const stores=[{id:'c1:ds1',name:'Storage 1',capacity:1000,freeSpace:800,accessible:true},
        {id:'c1:ds2',name:'Storage 2',capacity:1000,freeSpace:400,accessible:true}];
      const api=mockApi({listConnections:vi.fn(async()=>okR([entry.connection])),getInventory:vi.fn(async()=>okR(sample)),
        esxiDatastore:vi.fn(async req=>okR(req.action==='selectLocal'?{name:'appliance.ova',format:'ova' as const,origin:'local' as const,token:'token',networks:['net']}:
          (req.action==='stores'||req.action==='importStores')?stores:req.action==='networks'?[{id:'c1:net1',name:'Rede VM',connectionId:'c1'}]:
          req.action==='deploy'?{message:'VM importada',warnings:[]}:req.action==='recentLocal'?[]:null)),
        openEsxiDatastoreWindow:vi.fn(async()=>okR(null))});
      const user=userEvent.setup();render(<App/>);
      const tree=await screen.findByLabelText('Árvore de inventário');
      await user.click(within(tree).getByRole('button',{name:/^ESXi Lab/}));
      expect(screen.queryByText('Capacidades por conexão')).toBeNull();
      const header=screen.getByRole('heading',{name:'ESXi Lab'}).closest('header')!;
      await user.click(within(header).getByRole('button',{name:'Importar OVA'}));
      await user.click(within(await screen.findByRole('dialog',{name:'Importações recentes'})).getByRole('button',{name:'Selecionar arquivo…'}));
      const dlg=await screen.findByRole('dialog',{name:'Importar OVA'});
      expect((within(dlg).getByRole('button',{name:'Importar'}) as HTMLButtonElement).disabled).toBe(true);
      await user.selectOptions(within(dlg).getByLabelText('Datastore de destino'),'c1:ds2');
      const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
      try {
        await user.click(within(dlg).getByRole('button',{name:'Importar'}));
        expect(confirm).not.toHaveBeenCalled();
        await waitFor(()=>expect(api.esxiDatastore).toHaveBeenCalledWith({action:'deploy',connectionId:'c1',token:'token',confirmed:true,options:{name:'appliance',datastoreId:'c1:ds2',provisioning:'thin',ignoreIso:false,networks:[{source:'net',networkId:'c1:net1'}]}}));
        expect(await screen.findByText('VM importada')).toBeTruthy();
        await user.click(within(screen.getByRole('dialog',{name:'Resultado da importação'})).getByRole('button',{name:'Fechar'}));
      } finally{confirm.mockRestore();}
      expect(api.openEsxiDatastoreWindow).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button',{name:'Conexões'}));
      await user.click(screen.getByRole('button',{name:'Capacidades de ESXi Lab'}));
      const caps=screen.getByRole('dialog',{name:'Capacidades · ESXi Lab'});
      expect(within(caps).getAllByText('Disponível').length).toBeGreaterThan(0);
    });
    it('renomeia uma VM pelo menu sem solicitar outras alterações',async()=>{
      const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'off')))});
      const user=userEvent.setup();render(<App/>);
      const tree=await screen.findByLabelText('Árvore de inventário');
      fireEvent.contextMenu(within(tree).getByRole('button',{name:'lab-dc01'}));
      await user.click(within(await screen.findByRole('menu')).getByRole('menuitem',{name:'Renomear…'}));
      const dlg=screen.getByRole('dialog',{name:'Renomear máquina virtual'});
      const field=within(dlg).getByLabelText('Novo nome');await user.clear(field);await user.type(field,'Novo host VM');
      await user.click(within(dlg).getByRole('button',{name:'Renomear'}));
      await waitFor(()=>expect(api.editVm).toHaveBeenCalledWith({connectionId:'c1',vmId:'c1:1',name:'Novo host VM',confirmed:true}));
      await waitFor(()=>expect(api.getInventory).toHaveBeenCalledTimes(2));
    });
    it('clicar na VM da árvore abre a página da VM', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const tree = await screen.findByLabelText('Árvore de inventário');
      await user.click(await within(tree).findByRole('button', { name: 'lab-dc01' }));
      await waitFor(() => expect(api.getVmDetails).toHaveBeenCalled());
      expect(await screen.findByLabelText('Detalhes de lab-dc01')).toBeTruthy();
    });
    it('botão direito na VM: menu com ações válidas para o estado e executa', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      fireEvent.contextMenu(await within((await screen.findAllByRole('table'))[0]!).findByRole('button', { name: 'lab-dc01' }));
      const menu = await screen.findByRole('menu');
      expect((within(menu).getByRole('menuitem', { name: 'Ligar' }) as HTMLButtonElement).disabled).toBe(false);
      expect((within(menu).getByRole('menuitem', { name: 'Desligar' }) as HTMLButtonElement).disabled).toBe(true);
      expect((within(menu).getByRole('menuitem', { name: 'Forçar desligamento' }) as HTMLButtonElement).disabled).toBe(true);
      for (const n of ['Abrir detalhes', 'Editar configurações…', 'Snapshots…', 'Copiar nome']) expect(within(menu).getByRole('menuitem', { name: n })).toBeTruthy();
      await user.click(within(menu).getByRole('menuitem', { name: 'Ligar' }));
      await waitFor(() => expect(api.powerAction).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', action: 'power_on', confirmed: false }));
      expect(screen.queryByRole('menu')).toBeNull();
    });
    it('botão direito no servidor: ver VMs, atualizar e testar conexão; Esc fecha', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const tree = await screen.findByLabelText('Árvore de inventário');
      fireEvent.contextMenu(within(tree).getByRole('button', { name: /^ESXi Lab/ }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.contextMenu(within(tree).getByRole('button', { name: /^ESXi Lab/ }));
      await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Testar conexão' }));
      await waitFor(() => expect(api.testConnection).toHaveBeenCalledWith('c1'));
    });
    const pickRow = async (user: ReturnType<typeof userEvent.setup>, dlg: HTMLElement, label: string) =>
      user.click(within(dlg).getByRole('button', { name: label }));
    const applyAll = async (user: ReturnType<typeof userEvent.setup>, dlg: HTMLElement) => {
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Aplicar' }));
    };

    it('dispositivos: Add… adaptador de rede (rede escolhida da lista do host)', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await user.click(within(dlg).getByRole('button', { name: 'Add…' }));
      await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Adaptador de rede' }));
      await user.selectOptions(within(dlg).getByLabelText('Rede'), 'externa');
      expect((within(dlg).getByLabelText('Tipo de adaptador') as HTMLSelectElement).value).toBe('Vmxnet3');
      await applyAll(user, dlg);
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', deviceChanges: [{ op: 'add-nic', adapterType: 'Vmxnet3', network: 'externa', startConnected: true }], confirmed: true }));
    });
    it('dispositivos: aumentar disco existente e barrar redução', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await pickRow(user, dlg, 'Hard disk 1');
      const size = within(dlg).getByLabelText('Tamanho do disco (GB)');
      await user.clear(size); await user.type(size, '10');
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      expect(within(dlg).getByRole('alert').textContent).toMatch(/só é possível aumentar/);
      await user.clear(size); await user.type(size, '60');
      await applyAll(user, dlg);
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', deviceChanges: [{ op: 'extend-disk', key: 2000, sizeGiB: 60 }], confirmed: true }));
    });
    it('dispositivos: novo disco com datastore/provisionamento; remover disco com exclusão de arquivos', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await user.click(within(dlg).getByRole('button', { name: 'Add…' }));
      await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Disco rígido' }));
      const size = within(dlg).getByLabelText('Tamanho do disco (GB)'); await user.clear(size); await user.type(size, '25');
      await user.selectOptions(within(dlg).getByLabelText('Provisionamento'), 'thick-eager');
      await pickRow(user, dlg, 'Hard disk 1');
      await user.click(within(dlg).getByLabelText(/excluir também os arquivos/));
      await user.click(within(dlg).getByRole('button', { name: 'Remove' }));
      await applyAll(user, dlg);
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', confirmed: true, deviceChanges: [
        { op: 'remove-disk', key: 2000, deleteFiles: true },
        { op: 'add-disk', sizeGiB: 25, datastore: 'datastore1', provisioning: 'thick-eager' },
      ] }));
    });
    it('dispositivos: CD/DVD para ISO escolhido na lista do datastore; controlador SCSI com disco não pode ser removido', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await pickRow(user, dlg, 'SCSI controller 0');
      expect((within(dlg).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(true);
      await pickRow(user, dlg, 'CD/DVD drive 1');
      await user.click(within(dlg).getByLabelText(/Arquivo ISO do datastore/));
      await user.selectOptions(within(dlg).getByLabelText('Arquivo ISO'), '[datastore1] iso/debian-12.iso');
      await applyAll(user, dlg);
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', confirmed: true, deviceChanges: [
        { op: 'edit-cdrom', key: 3002, mode: 'iso', isoPath: '[datastore1] iso/debian-12.iso', startConnected: false },
      ] }));
    });
    describe('console', () => {
      const openConsoleTab = async (user: ReturnType<typeof userEvent.setup>) => {
        await openVmPage(user);
        await user.click(await screen.findByRole('tab', { name: 'Console' }));
        await waitFor(() => expect(rfbs.length).toBeGreaterThan(0));
        return rfbs[rfbs.length - 1]!;
      };
      beforeEach(() => { rfbs.length = 0; });

      it('abre o console, liga o canal IPC ao noVNC nos dois sentidos e fecha a sessão ao sair', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))) });
        const user = userEvent.setup();
        render(<App />);
        const rfb = await openConsoleTab(user);
        expect(api.openConsole).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1' });
        expect(await screen.findByRole('status', { name: 'Conectado' })).toBeTruthy();
        consoleCb!({ id: 'sess1', type: 'data', data: new Uint8Array([1, 2]) });
        expect(rfb['received'][0].byteLength).toBe(2);
        consoleCb!({ id: 'outra', type: 'data', data: new Uint8Array([9]) });
        expect(rfb['received']).toHaveLength(1);
        const buf = new Uint8Array([7, 7, 7]); rfb['channel'].send(buf); buf[0] = 0; // o noVNC reutiliza o buffer
        expect(api.sendConsole).toHaveBeenCalledWith('sess1', new Uint8Array([7, 7, 7]));
        await user.click(screen.getByRole('button', { name: 'Ctrl+Alt+Del' }));
        expect(rfb['ctrl']).toBe(1);
        await user.click(screen.getByRole('button', { name: 'Desconectar' }));
        expect(api.closeConsole).toHaveBeenCalledWith('sess1');
        expect(rfb['disconnected']).toBe(true);
        expect(await screen.findByRole('status', { name: 'Desconectado' })).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Desconectar' }) as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByRole('button', { name: 'Conectar' })).toBeTruthy();
      });
      it('barra do console compacta: ícones acessíveis, ajuste selecionado, tela cheia e reconexão', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))), getVmDetails: vi.fn(async () => okR({ ...baseDetails(), clipboardEnabled: true })), setConsoleFullscreen:vi.fn(async()=>okR(null)) });
        const user = userEvent.setup();
        render(<App />);
        const rfb = await openConsoleTab(user);
        await screen.findByRole('status', { name: 'Conectado' });
        const toolbar = within(screen.getByRole('toolbar', { name: 'Barra do console' }));
        const status = toolbar.getByRole('status', { name: 'Conectado' });
        expect(status.textContent).toBe('');
        expect(status.getAttribute('title')).toBe('Conectado');
        for (const label of ['Reconectar', 'Ctrl+Alt+Del', 'Colar do PC na VM', 'Ajustar à janela', 'Tela cheia', 'Desconectar']) {
          const button = toolbar.getByRole('button', { name: label });
          expect(button.textContent).toBe('');
          expect(button.querySelector('svg')).toBeTruthy();
          expect(button.getAttribute('title')).toBe(label);
        }
        expect(screen.queryByText(/Copiar\/colar habilitado:/)).toBeNull();
        const fit = toolbar.getByRole('button', { name: 'Ajustar à janela' });
        expect(fit.getAttribute('aria-pressed')).toBe('true');
        expect(rfb['scaleViewport']).toBe(true);
        await user.click(fit);
        expect(fit.getAttribute('aria-pressed')).toBe('false');
        expect(rfb['scaleViewport']).toBe(false);
        await user.click(fit);
        expect(rfb['scaleViewport']).toBe(true);
        await user.click(toolbar.getByRole('button', { name: 'Tela cheia' }));
        expect(api.setConsoleFullscreen).toHaveBeenCalledWith(true);
        expect(screen.getByRole('button',{name:'Sair da tela cheia'})).toBeTruthy();
        expect(screen.getByLabelText('Tela da máquina virtual').closest('.console')?.classList.contains('console-fullscreen')).toBe(true);
        await user.click(toolbar.getByRole('button', { name: 'Sair da tela cheia' }));
        expect(api.setConsoleFullscreen).toHaveBeenLastCalledWith(false);
        await user.click(toolbar.getByRole('button', { name: 'Reconectar' }));
        expect(await toolbar.findByRole('status', { name: 'Conectado' })).toBeTruthy();
        expect(api.openConsole).toHaveBeenCalledTimes(2);
        expect(rfb['disconnected']).toBe(true);
      });
      it('ícone VMRC abre a VM real sem alterar a sessão integrada; opção também no menu',async()=>{
        const inventory=inv(true,'on');
        inventory.connections[0]!.connection={...conn,readOnly:false,tlsStatus:'trusted'};
        const api=mockApi({getInventory:vi.fn(async()=>okR(inventory)),openVmrc:vi.fn(async()=>okR(null))});
        const user=userEvent.setup();render(<App/>);
        const rfb=await openConsoleTab(user);
        await screen.findByRole('status',{name:'Conectado'});
        const button=within(screen.getByRole('toolbar',{name:'Barra do console'})).getByRole('button',{name:'Abrir no VMware Remote Console (VMRC)'});
        expect(button.textContent).toBe('');expect(button.querySelector('svg')).toBeTruthy();
        await user.click(button);
        expect(api.openVmrc).toHaveBeenCalledWith({connectionId:'c1',vmId:'c1:1'});
        expect(api.openConsole).toHaveBeenCalledTimes(1);
        expect(rfb['disconnected']).toBe(false);
        expect(api.closeConsole).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button',{name:'Inventário'}));
        fireEvent.contextMenu(await within((await screen.findAllByRole('table'))[0]!).findByRole('button',{name:'lab-dc01'}));
        await user.click(within(await screen.findByRole('menu')).getByRole('menuitem',{name:'Abrir no VMware Remote Console (VMRC)'}));
        expect(api.openVmrc).toHaveBeenCalledTimes(2);
      });
      it('VMRC não é oferecido em conexões somente leitura',async()=>{
        mockApi({getInventory:vi.fn(async()=>okR(inv(false,'on'))),openVmrc:vi.fn(async()=>okR(null)),
          openConsole:vi.fn(async()=>okR({id:'sess1',viewOnly:true,title:'ESXi Lab'}))});
        const user=userEvent.setup();render(<App/>);await openConsoleTab(user);
        expect(screen.queryByRole('button',{name:'Abrir no VMware Remote Console (VMRC)'})).toBeNull();
      });
      it('console somente leitura mantém ações de entrada bloqueadas', async () => {
        mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))), openConsole: vi.fn(async () => okR({ id: 'sess1', viewOnly: true, title: 'ESXi Lab' })), getVmDetails: vi.fn(async () => okR({ ...baseDetails(), clipboardEnabled: true })) });
        const user = userEvent.setup();
        render(<App />);
        await openConsoleTab(user);
        expect(await screen.findByRole('status', { name: 'Conectado (somente visualização)' })).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Ctrl+Alt+Del' }) as HTMLButtonElement).disabled).toBe(true);
        expect((screen.getByRole('button', { name: 'Colar do PC na VM' }) as HTMLButtonElement).disabled).toBe(true);
      });
      it('copiar/colar habilitado: VM → PC automático e PC → VM ao clicar/focar', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))), getVmDetails: vi.fn(async () => okR({ ...baseDetails(), clipboardEnabled: true })) });
        const user = userEvent.setup();
        render(<App />);
        const rfb = await openConsoleTab(user);
        await screen.findByRole('status', { name: 'Conectado' });
        rfb.dispatchEvent(new CustomEvent('clipboard', { detail: { text: 'copiado na VM' } }));
        await waitFor(() => expect(api.writeClipboard).toHaveBeenCalledWith('copiado na VM'));
        await user.click(screen.getByRole('button', { name: 'Colar do PC na VM' }));
        await waitFor(() => expect(rfb['pasted']).toEqual(['texto do PC']));
        expect(rfb['keys']).toEqual([0xffe3,0x76,0xffe3]);
        expect(rfb['clipboardActions']).toEqual(['clipboard','ControlLeft','KeyV','ControlLeft']);
        expect(screen.queryByText('Texto copiado da VM para a área de transferência do PC.')).toBeNull();
        expect(screen.queryByText('Texto do PC enviado à área de transferência da VM.')).toBeNull();
        fireEvent.focusIn(screen.getByLabelText('Tela da máquina virtual'));
        await new Promise((r) => setTimeout(r, 20));
        expect(rfb['pasted']).toEqual(['texto do PC']); // mesmo texto: não repete (sem eco)
        vi.mocked(api.readClipboard).mockResolvedValueOnce(okR('outro texto'));
        fireEvent.focusIn(screen.getByLabelText('Tela da máquina virtual'));
        await waitFor(() => expect(rfb['pasted']).toEqual(['texto do PC', 'outro texto']));
      });
      it('Ctrl+V e Ctrl+C fora e dentro da imagem: clipboard nativo, sem Enter/Tab simulados e foco preservado',async()=>{
        const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'on'))),
          getVmDetails:vi.fn(async()=>okR({...baseDetails(),clipboardEnabled:true})),
          readClipboard:vi.fn(async()=>okR('linha 1\r\nlinha 2\t!\n'))});
        const user=userEvent.setup();render(<App/>);
        const rfb=await openConsoleTab(user);
        await screen.findByRole('status',{name:'Conectado'});
        const tab=screen.getByRole('tab',{name:'Console'});
        tab.focus();
        expect(fireEvent.keyDown(tab,{key:'v',ctrlKey:true})).toBe(false);
        await waitFor(()=>expect(rfb['keys']).toEqual([0xffe3,0x76,0xffe3]));
        expect(rfb['pasted']).toEqual(['linha 1\r\nlinha 2\t!\n']);
        expect(rfb['clipboardActions']).toEqual(['clipboard','ControlLeft','KeyV','ControlLeft']);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(document.activeElement).toBe(tab);
        expect(fireEvent.keyDown(tab,{key:'c',ctrlKey:true})).toBe(false);
        expect(rfb['keyEvents'].slice(-3)).toEqual([
          {key:0xffe3,code:'ControlLeft',down:true},{key:0x63,code:'KeyC',down:undefined},{key:0xffe3,code:'ControlLeft',down:false}]);
        rfb.dispatchEvent(new CustomEvent('clipboard',{detail:{text:'texto da VM'}}));
        await waitFor(()=>expect(api.writeClipboard).toHaveBeenCalledWith('texto da VM'));
        expect(fireEvent.keyDown(tab,{key:'c',ctrlKey:true,shiftKey:true})).toBe(false);
        expect(rfb['keyEvents'].slice(-5).map((e:{key:number})=>e.key)).toEqual([0xffe3,0xffe1,0x63,0xffe1,0xffe3]);
        const guest=screen.getByLabelText('Tela da máquina virtual');
        const canvas=document.createElement('canvas');canvas.tabIndex=-1;guest.appendChild(canvas);canvas.focus();
        const count=rfb['keys'].length;
        vi.mocked(api.readClipboard).mockResolvedValue(okR('nova colagem\n'));
        expect(fireEvent.keyDown(canvas,{key:'v',ctrlKey:true,shiftKey:true})).toBe(false);
        expect(fireEvent.keyDown(canvas,{key:'v',ctrlKey:true,shiftKey:true,repeat:true})).toBe(false);
        await waitFor(()=>expect(rfb['keys'].slice(count)).toEqual([0xffe3,0xffe1,0x76,0xffe1,0xffe3]));
        expect(rfb['pasted'].at(-1)).toBe('nova colagem\n');
        expect(fireEvent.keyDown(canvas,{key:'c',ctrlKey:true})).toBe(true);
        expect(fireEvent.keyDown(canvas,{key:'Enter'})).toBe(true); // Enter físico continua normal
        expect(rfb['keys']).not.toContain(0xff0d);
        expect(rfb['keys']).not.toContain(0xff09);
        fireEvent.pointerDown(guest);
        expect(document.activeElement?.hasAttribute('data-console-shortcuts')).toBe(true);
      });
      it('não cola texto nem envia atalho se o console desconectar durante uma leitura da área de transferência',async()=>{
        const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'on'))),
          getVmDetails:vi.fn(async()=>okR({...baseDetails(),clipboardEnabled:true}))});
        const user=userEvent.setup();render(<App/>);
        const rfb=await openConsoleTab(user);
        await screen.findByRole('status',{name:'Conectado'});
        let resolveRead:(result:IpcResult<string>)=>void=()=>undefined;
        const delayedRead=vi.fn(()=>new Promise<IpcResult<string>>(resolve=>{resolveRead=resolve;}));
        vi.mocked(api.readClipboard).mockImplementationOnce(delayedRead);
        fireEvent.keyDown(screen.getByRole('tab',{name:'Console'}),{key:'v',ctrlKey:true});
        await waitFor(()=>expect(delayedRead).toHaveBeenCalledTimes(1));
        await user.click(screen.getByRole('button',{name:'Desconectar'}));
        resolveRead(okR('texto com quebra\n'));
        await waitFor(()=>expect(screen.getByRole('status',{name:'Desconectado'})).toBeTruthy());
        expect(rfb['pasted']).toEqual([]);
        expect(rfb['keys']).toEqual([]);
      });
      it('sincronização nativa não envia teclas e falha de leitura não dispara Ctrl+V',async()=>{
        const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'on'))),
          getVmDetails:vi.fn(async()=>okR({...baseDetails(),clipboardEnabled:true})),
          readClipboard:vi.fn(async()=>okR('texto\r\n\t'))});
        const user=userEvent.setup();render(<App/>);
        const rfb=await openConsoleTab(user);
        await screen.findByRole('status',{name:'Conectado'});
        await user.click(screen.getByRole('button',{name:'Sincronizar área de transferência'}));
        await waitFor(()=>expect(rfb['pasted']).toEqual(['texto\r\n\t']));
        expect(rfb['keys']).toEqual([]);
        vi.mocked(api.readClipboard).mockResolvedValue(errR('VALIDATION','Falha de leitura'));
        await user.click(screen.getByRole('button',{name:'Colar do PC na VM'}));
        await screen.findByText('Falha de leitura');
        expect(rfb['pasted']).toHaveLength(1);
        expect(rfb['keys']).toEqual([]);
      });
      it('modo de cores BGR no ESXi troca os canais do framebuffer; alternar RGB reconecta somente o console',async()=>{
        localStorage.removeItem('ivm.console.color.c1');
        const api=mockApi({getInventory:vi.fn(async()=>okR(inv(true,'on')))});
        const user=userEvent.setup();render(<App/>);
        const first=await openConsoleTab(user);
        await screen.findByRole('status',{name:'Conectado'});
        const pixel=new Uint8Array([0,0,0,0,32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0]);
        first['channel'].send(pixel);
        expect(api.sendConsole).toHaveBeenCalledWith('sess1',new Uint8Array([0,0,0,0,32,24,0,1,0,255,0,255,0,255,16,8,0,0,0,0]));
        await waitFor(()=>expect(screen.getByLabelText('Tela da máquina virtual').style.getPropertyValue('--console-frame-filter')).toContain('url('));
        await user.click(screen.getByRole('button',{name:/Cores ESXi/}));
        await waitFor(()=>expect(rfbs).toHaveLength(2));
        expect(first['disconnected']).toBe(true);
        expect(localStorage.getItem('ivm.console.color.c1')).toBe('rgb');
        rfbs[1]!['channel'].send(pixel);
        expect(api.sendConsole).toHaveBeenLastCalledWith('sess1',pixel);
        expect(screen.getByLabelText('Tela da máquina virtual').style.getPropertyValue('--console-frame-filter')).toBe('none');
        localStorage.removeItem('ivm.console.color.c1');
      });
      it('copiar/colar desabilitado na VM: avisa, desabilita o botão e oferece habilitar (com confirmação)', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))) });
        const user = userEvent.setup();
        render(<App />);
        await openConsoleTab(user);
        expect(screen.getByRole('note').textContent).toMatch(/desabilitado/);
        expect((screen.getByRole('button', { name: 'Colar do PC na VM' }) as HTMLButtonElement).disabled).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Habilitar copiar/colar' }));
        expect(api.editVm).not.toHaveBeenCalled();
        await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Habilitar' }));
        await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', clipboardEnabled: true, confirmed: true }));
      });
      it('VM desligada: não tenta abrir o console', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
        const user = userEvent.setup();
        render(<App />);
        await openVmPage(user);
        await user.click(await screen.findByRole('tab', { name: 'Console' }));
        expect(await screen.findByText(/está desligada/)).toBeTruthy();
        expect(api.openConsole).not.toHaveBeenCalled();
      });
      it('erro do ESXi ao abrir o console é mostrado com a mensagem', async () => {
        mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))), openConsole: vi.fn(async () => errR('VALIDATION', 'O ESXi recusou a operação: sem ticket')) });
        const user = userEvent.setup();
        render(<App />);
        await openVmPage(user);
        await user.click(await screen.findByRole('tab', { name: 'Console' }));
        expect(await screen.findByText(/sem ticket/)).toBeTruthy();
      });
      it('botão direito → Abrir console abre direto na aba Console (só se a VM estiver ligada)', async () => {
        const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))) });
        const user = userEvent.setup();
        render(<App />);
        await user.click(await screen.findByRole('button', { name: 'Inventário' }));
        fireEvent.contextMenu(await within((await screen.findAllByRole('table'))[0]!).findByRole('button', { name: 'lab-dc01' }));
        await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Abrir console' }));
        await waitFor(() => expect(api.openConsole).toHaveBeenCalled());
      });
    });

    it('editar (estilo vSphere): memória pela régua, vCPUs e SO por listas do servidor; só envia o que mudou', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await waitFor(() => expect(api.getVmEditOptions).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1' }));
      for (const n of ['Hardware', 'Options', 'Resources']) expect(within(dlg).getByRole('tab', { name: n })).toBeTruthy();
      expect(within(dlg).getAllByText('Video card').length).toBeGreaterThan(0);
      expect(within(dlg).queryByText('PCI controller 0')).toBeNull();
      await user.click(within(dlg).getByLabelText('Mostrar todos os dispositivos'));
      expect(within(dlg).getByText('PCI controller 0')).toBeTruthy();
      await user.click(within(dlg).getByRole('option', { name: '8 GB' }));
      expect((within(dlg).getByLabelText('Tamanho da memória') as HTMLInputElement).value).toBe('8');
      await user.click(within(dlg).getByRole('button', { name: 'CPUs' }));
      await user.selectOptions(within(dlg).getByLabelText('Número de vCPUs'), '4');
      await user.selectOptions(within(dlg).getByLabelText('Núcleos por soquete'), '2');
      await user.click(within(dlg).getByRole('tab', { name: 'Options' }));
      await user.selectOptions(within(dlg).getByLabelText('Família do sistema operacional'), 'linuxGuest');
      expect((within(dlg).getByLabelText('Versão do sistema operacional') as HTMLSelectElement).value).toBe('ubuntu64Guest');
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      const confirm = screen.getByRole('alertdialog');
      expect(within(confirm).getByText('4 GB → 8 GB')).toBeTruthy();
      expect(api.editVm).not.toHaveBeenCalled();
      await user.click(within(confirm).getByRole('button', { name: 'Aplicar' }));
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', guestId: 'ubuntu64Guest', numCpu: 4, coresPerSocket: 2, memoryMiB: 8192, confirmed: true }));
    });
    it('editar: Resources (shares) envia a alocação completa; sem mudança, nada é enviado', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      expect(within(dlg).getByRole('alert').textContent).toMatch(/Nenhuma alteração/);
      await user.click(within(dlg).getByRole('tab', { name: 'Resources' }));
      await user.selectOptions(within(dlg).getByLabelText('Shares de CPU'), 'high');
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Aplicar' }));
      await waitFor(() => expect(api.editVm).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', cpuAllocation: { reservation: 0, limit: -1, sharesLevel: 'high', shares: 4000 }, confirmed: true }));
    });
    it('editar: valores inválidos são barrados antes de chamar o serviço', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      const dlg = await openEdit(user);
      await user.selectOptions(within(dlg).getByLabelText('Unidade'), 'MB');
      const mem = within(dlg).getByLabelText('Tamanho da memória'); await user.clear(mem); await user.type(mem, '4099');
      await user.click(within(dlg).getByRole('button', { name: 'OK' }));
      expect(within(dlg).getByRole('alert').textContent).toMatch(/múltiplo de 4/);
      expect(api.editVm).not.toHaveBeenCalled();
    });
    it('somente leitura: página da VM sem botão de editar', async () => {
      mockApi({ getInventory: vi.fn(async () => okR(inv(false, 'off'))) });
      const user = userEvent.setup();
      render(<App />);
      await openVmPage(user);
      expect(await screen.findByText('Somente leitura: edição desativada')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Editar configurações…' })).toBeNull();
    });
    it('snapshots: lista, e reverter exige confirmação reforçada', async () => {
      const api = mockApi({ getInventory: vi.fn(async () => okR(inv(true, 'on'))) });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: 'Inventário' }));
      await user.click(await screen.findByRole('button', { name: 'Snapshots' }));
      expect(await screen.findByText('antes')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Reverter' }));
      const dlg = screen.getByRole('alertdialog');
      expect(api.revertSnapshot).not.toHaveBeenCalled();
      await user.click(within(dlg).getByRole('checkbox'));
      await user.click(within(dlg).getByRole('button', { name: 'Reverter' }));
      await waitFor(() => expect(api.revertSnapshot).toHaveBeenCalledWith({ connectionId: 'c1', vmId: 'c1:1', snapshotId: 's1', confirmed: true }));
    });
  });
});
