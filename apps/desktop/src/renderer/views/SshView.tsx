import { useScrollableTabs, tabStripKey } from '../keyboard-navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { HostKeyProbeDTO, SftpEntryDTO, SftpOpenDTO, SshCredentialDTO, SshEvent, SshProfileDTO, SshSystemInfoDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog, Empty } from '../components';
import { availabilityLabels, useSshAvailability } from './useSshAvailability';
import { SshMonitor } from './SshMonitor';
import { SftpFileManager } from './SftpFileManager';
import { SftpSidebarList } from './SftpSidebarList';
import { IVM_TERMINAL_THEME } from '../terminalTheme';
import { installTerminalSyntaxHighlight } from '../terminalSyntaxHighlight';

type WorkspaceMode = 'servers' | 'workspace' | 'sftp';
interface Props {
  prefill: { name: string; host: string } | null; onPrefillUsed: () => void;
  isActiveView: boolean;
  workspaceMode: WorkspaceMode; onWorkspaceModeChange: (mode: WorkspaceMode) => void;
  onNotice: (m: string) => void; onError: (m: string | null) => void;
}
interface FormState {
  id?: string; name: string; nameMode: 'auto' | 'custom'; host: string; port: string; username: string;
  authType: 'password' | 'key'; secret: string; passphrase: string; credentialId: string;
}
interface CredentialFormState { id?: string; originalAuthType?: 'password' | 'key'; label: string; username: string; authType: 'password' | 'key'; secret: string; passphrase: string }
type TerminalTab = { uid: string; kind: 'terminal'; profile: SshProfileDTO; sessionId?: string; state: string };
type FileTab = { uid: string; kind: 'files'; profile: SshProfileDTO; sessionId: string; initialPath: string };
type WorkspaceTab = TerminalTab | FileTab;
const EMPTY: FormState = { name: '', nameMode: 'auto', host: '', port: '22', username: '', authType: 'password', secret: '', passphrase: '', credentialId: '' };
const EMPTY_CREDENTIAL: CredentialFormState = { label: '', username: '', authType: 'password', secret: '', passphrase: '' };

/** Terminal SSH persistente: alternar de aba não encerra a sessão. */
function TerminalPane({ profile, visible, onState }: { profile: SshProfileDTO; visible: boolean; onState: (s: 'connected' | 'closed' | 'error', info: string, sessionId?: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef(onState); cb.current = onState;
  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({ allowProposedApi: true, cursorBlink: true, drawBoldTextInBrightColors: true, fontSize: 14, scrollback: 5000, fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace', theme: IVM_TERMINAL_THEME });
    const fit = new FitAddon(); term.loadAddon(fit); term.open(el);
    const syntaxHighlight = installTerminalSyntaxHighlight(term);
    const doFit = () => { try { fit.fit(); } catch { /* contêiner oculto */ } };
    doFit();
    let sid: string | null = null; let disposed = false; const early: SshEvent[] = [];
    const handle = (ev: SshEvent) => {
      if (ev.type === 'data') { term.write(ev.data); return; }
      term.write(`\r\n\x1b[33m[${ev.reason || 'Sessão encerrada'}]\x1b[0m\r\n`); cb.current('closed', ev.reason || 'Sessão encerrada.');
    };
    const off = window.ivm.onSshEvent((ev) => { if (sid === null) early.push(ev); else if (ev.id === sid) handle(ev); });
    const copySel = () => { const t = term.getSelection(); void window.ivm.writeClipboard(t); term.clearSelection(); };
    const pasteClip = () => { void window.ivm.readClipboard().then((r) => { if (r.ok && r.data) term.paste(r.data); }); };
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
      const k = e.key.toLowerCase();
      if (k === 'c' && term.hasSelection()) { copySel(); return false; }
      if (k === 'v') { e.preventDefault(); pasteClip(); return false; }
      return true;
    });
    const onCtx = (e: MouseEvent) => { e.preventDefault(); if (term.hasSelection()) copySel(); else pasteClip(); };
    el.addEventListener('contextmenu', onCtx);
    const ro = new ResizeObserver(doFit); ro.observe(el);
    void (async () => {
      try {
        const r = await unwrap(window.ivm.openSsh({ profileId: profile.id, cols: term.cols, rows: term.rows }));
        if (disposed) { window.ivm.closeSsh(r.id); return; }
        sid = r.id; cb.current('connected', r.title, r.id);
        early.filter((e) => e.id === r.id).forEach(handle); early.length = 0;
        term.onData((d) => window.ivm.writeSsh(r.id, d));
        term.onResize(({ cols, rows }) => window.ivm.resizeSsh(r.id, cols, rows));
        term.focus();
      } catch (e) { const m = errorMessage(e); term.write(`\r\n\x1b[31m${m}\x1b[0m\r\n`); cb.current('error', m); }
    })();
    return () => { disposed = true; off(); ro.disconnect(); syntaxHighlight.dispose(); el.removeEventListener('contextmenu', onCtx); if (sid) window.ivm.closeSsh(sid); term.dispose(); };
  }, [profile.id]);
  return <div className="term-host" ref={host} style={{ display: visible ? 'block' : 'none' }} aria-label={`Terminal ${profile.name}`} />;
}

export function SshView({ prefill, onPrefillUsed, isActiveView, workspaceMode, onWorkspaceModeChange, onNotice, onError }: Props) {
  const tabStrip=useScrollableTabs<HTMLElement>();
  const [profiles, setProfiles] = useState<SshProfileDTO[]>([]);
  const [credentials, setCredentials] = useState<SshCredentialDTO[]>([]);
  const [form, setForm] = useState<FormState | null>(null);
  const [credentialForm, setCredentialForm] = useState<CredentialFormState | null>(null);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [quickHost, setQuickHost] = useState('');
  const [probe, setProbe] = useState<{ key: HostKeyProbeDTO; profile: SshProfileDTO; then: 'terminal' | 'files' | 'none' } | null>(null);
  const [toDelete, setToDelete] = useState<SshProfileDTO | null>(null);
  const [logVisible, setLogVisible] = useState(true);
  const [logEntries, setLogEntries] = useState<Array<{ id: number; time: string; level: 'info' | 'error'; message: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [systemInfo, setSystemInfo] = useState<Record<string, { status: 'loading' } | { status: 'ready'; data: SshSystemInfoDTO } | { status: 'error'; message: string }>>({});
  const systemInfoRequested = useRef(new Set<string>());
  const seq = useRef(1);
  const logSeq = useRef(1);
  const addLog = (message: string, level: 'info' | 'error' = 'info') => setLogEntries((items) => [...items.slice(-99), { id: logSeq.current++, time: new Date().toLocaleTimeString('pt-BR'), level, message }]);

  const load = useCallback(async () => {
    try {
      const result = await unwrap(window.ivm.listSshProfiles());
      setProfiles(result);
      setSelectedProfileId((current) => current && result.some((p) => p.id === current) ? current : (result[0]?.id ?? null));
    } catch (e) { onError(errorMessage(e)); }
    try { setCredentials(await unwrap(window.ivm.listSshCredentials())); }
    catch (e) { onError(errorMessage(e)); }
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (prefill) {
      setForm({ ...EMPTY, name: prefill.name || prefill.host, nameMode: 'custom', host: prefill.host });
      onPrefillUsed();
    }
  }, [prefill, onPrefillUsed]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); onError(null);
    try { await fn(); } catch (e) { const message = errorMessage(e); addLog(message, 'error'); onError(message); }
    finally { setBusy(false); }
  };
  const displayName = (profile: SshProfileDTO) => profile.name?.trim() || profile.host;
  const set = (patch: Partial<FormState>) => setForm((current) => current ? { ...current, ...patch } : current);
  const changeHost = (host: string) => setForm((current) => current ? {
    ...current, host, ...(current.nameMode === 'auto' ? { name: host.trim() } : {}),
  } : current);
  const startNewProfile = (host = '') => {
    const normalized = host.trim();
    setForm({ ...EMPTY, host: normalized, name: normalized, nameMode: 'auto' });
    setSelectedProfileId(null);
  };

  const addTerminalTab = (profile: SshProfileDTO) => {
    const existing = tabs.find((tab): tab is TerminalTab => tab.kind === 'terminal' && tab.profile.id === profile.id);
    if (existing) { setActive(existing.uid); setSelectedProfileId(profile.id); onWorkspaceModeChange('workspace'); return; }
    const uid = `t${seq.current++}`;
    setSelectedProfileId(profile.id);
    setTabs((current) => [...current, { uid, kind: 'terminal', profile, state: 'Conectando…' }]);
    setActive(uid);
    onWorkspaceModeChange('workspace');
    addLog(`Terminal SSH iniciado: ${profile.host}`);
  };

  const ensureFileSession = async (profile: SshProfileDTO): Promise<FileTab | null> => {
    const existing = tabs.find((tab): tab is FileTab => tab.kind === 'files' && tab.profile.id === profile.id);
    if (existing) return existing;
    const session: SftpOpenDTO = await unwrap(window.ivm.openSftp({ profileId: profile.id }));
    const created: FileTab = { uid: `f${seq.current++}`, kind: 'files', profile, sessionId: session.id, initialPath: session.currentPath };
    setTabs((current) => [...current.filter((tab) => !(tab.kind === 'files' && tab.profile.id === profile.id)), created]);
    addLog(`Canal SFTP preparado: ${profile.host}`);
    return created;
  };

  const connect = (profile: SshProfileDTO) => {
    setSelectedProfileId(profile.id);
    if (profile.hostKeyStatus === 'pending') { verify(profile, 'terminal'); return; }
    addTerminalTab(profile);
    void run(async () => { await ensureFileSession(profile); onWorkspaceModeChange('workspace'); });
  };

  const openFiles = (profile: SshProfileDTO) => {
    setSelectedProfileId(profile.id);
    const terminal = tabs.find((tab): tab is TerminalTab => tab.kind === 'terminal' && tab.profile.id === profile.id);
    setActive(terminal?.uid ?? null);
    if (profile.hostKeyStatus === 'pending') { verify(profile, 'files'); return; }
    void run(async () => {
      await ensureFileSession(profile);
      onWorkspaceModeChange('sftp');
      addLog(`Gerenciador SFTP aberto: ${profile.host}`);
    });
  };

  const selectServer = (profile: SshProfileDTO) => {
    setSelectedProfileId(profile.id);
    const terminal = tabs.find((tab): tab is TerminalTab => tab.kind === 'terminal' && tab.profile.id === profile.id);
    if (terminal) {
      setActive(terminal.uid);
      void run(async () => { await ensureFileSession(profile); onWorkspaceModeChange('workspace'); });
    } else {
      setActive(null);
      onWorkspaceModeChange('servers');
    }
  };
  // Verifica a fingerprint SHA-256 antes de abrir SSH ou SFTP.
  // Essa função é usada pelos três fluxos: terminal, gerenciador SFTP e verificação manual.
  const verify = (profile: SshProfileDTO, then: 'terminal' | 'files' | 'none') => void run(async () => {
    setSelectedProfileId(profile.id);
    addLog(`Verificando chave SSH: ${profile.host}`);
    const key = await unwrap(window.ivm.probeSshHostKey(profile.id));
    setProbe({ key, profile, then });
  });

  const openRemoteFile = (sessionId: string, entry: SftpEntryDTO) => void run(async () => {
    const result = await unwrap(window.ivm.openSftpFile({ sessionId, path: entry.path }));
    if (result.editor) { addLog(`Editor aberto: ${entry.path}`); return; }
    if (result.opened) { addLog(`Arquivo aberto: ${result.fileName}`); onNotice(`"${result.fileName}" foi aberto no aplicativo associado. É uma cópia temporária; alterações locais não são enviadas automaticamente ao servidor.`); }
  });
  const closeTab = (uid: string) => void run(async () => {
    const tab = tabs.find((item) => item.uid === uid);
    if (!tab) return;
    const pairedFiles = tab.kind === 'terminal'
      ? tabs.find((item): item is FileTab => item.kind === 'files' && item.profile.id === tab.profile.id)
      : undefined;
    if (tab.kind === 'files') await unwrap(window.ivm.closeSftp(tab.sessionId));
    if (pairedFiles) await unwrap(window.ivm.closeSftp(pairedFiles.sessionId));
    addLog(`Sessão encerrada: ${displayName(tab.profile)} (${tab.kind === 'files' ? 'SFTP' : 'SSH'})`);
    setTabs((current) => current.filter((item) => item.uid !== uid && item.uid !== pairedFiles?.uid));
    if (tab.kind === 'terminal') {
      const next = tabs.find((item): item is TerminalTab => item.kind === 'terminal' && item.uid !== uid);
      setActive((current) => current === uid ? (next?.uid ?? null) : current);
      if (selectedProfileId === tab.profile.id) {
        setSelectedProfileId(next?.profile.id ?? null);
        onWorkspaceModeChange(next ? 'workspace' : 'servers');
      }
    } else if (workspaceMode === 'sftp' && selectedProfileId === tab.profile.id) {
      onWorkspaceModeChange('workspace');
    }
  });

  const submit = (event: FormEvent) => {
    event.preventDefault(); if (!form) return;
    void run(async () => {
      const host = form.host.trim();
      const base = { name: form.name.trim() || host, host, port: Number(form.port), username: form.username.trim(), authType: form.authType };
      const credential = form.credentialId ? { credentialId: form.credentialId } : {};
      let saved: SshProfileDTO;
      if (form.id) saved = await unwrap(window.ivm.updateSshProfile({ id: form.id, ...base, ...credential,
        ...(!form.credentialId && form.secret ? { secret: form.secret } : {}), ...(!form.credentialId && form.passphrase ? { passphrase: form.passphrase } : {}) }));
      else saved = await unwrap(window.ivm.createSshProfile({ ...base, ...credential, ...(!form.credentialId ? { secret: form.secret, ...(form.passphrase ? { passphrase: form.passphrase } : {}) } : {}) }));
      setSelectedProfileId(saved.id); setForm(null);
      onNotice(form.id ? 'Perfil atualizado.' : 'Servidor salvo. Selecione-o na lista para conectar.'); await load();
    });
  };

  const saveCredential = (event: FormEvent) => {
    event.preventDefault(); if (!credentialForm) return;
    void run(async () => {
      const base = { label: credentialForm.label.trim(), username: credentialForm.username.trim(), authType: credentialForm.authType };
      if (credentialForm.id) await unwrap(window.ivm.updateSshCredential({ id: credentialForm.id, ...base,
        ...(credentialForm.secret ? { secret: credentialForm.secret } : {}), ...(credentialForm.passphrase ? { passphrase: credentialForm.passphrase } : {}) }));
      else await unwrap(window.ivm.createSshCredential({ ...base, secret: credentialForm.secret, ...(credentialForm.passphrase ? { passphrase: credentialForm.passphrase } : {}) }));
      setCredentialForm(null); await load(); onNotice(credentialForm.id ? 'Credencial atualizada no cofre.' : 'Credencial protegida salva no cofre.');
    });
  };

  const availability = useSshAvailability(profiles, isActiveView && workspaceMode === 'servers');
  const visibleProfiles = profiles
    .filter((profile) => `${displayName(profile)} ${profile.host} ${profile.username} ${profile.port}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => displayName(a).localeCompare(displayName(b), 'pt-BR', { sensitivity: 'base' }));
  const monitored = isActiveView && workspaceMode !== 'servers'
    ? tabs.find((t): t is TerminalTab => t.kind === 'terminal' && t.profile.id === selectedProfileId && !!t.sessionId)
    : undefined;
  const selectedProfile = profiles.find((profile) => profile.id === selectedProfileId) ?? null;
  const requestSystemInfo = useCallback(async (profile: SshProfileDTO, force = false) => {
    if (profile.hostKeyStatus !== 'trusted') return;
    if (!force && systemInfoRequested.current.has(profile.id)) return;
    systemInfoRequested.current.add(profile.id);
    setSystemInfo((current) => ({ ...current, [profile.id]: { status: 'loading' } }));
    try {
      const data = await unwrap(window.ivm.getSshSystemInfo(profile.id));
      setSystemInfo((current) => ({ ...current, [profile.id]: { status: 'ready', data } }));
    } catch (e) {
      setSystemInfo((current) => ({ ...current, [profile.id]: { status: 'error', message: errorMessage(e) } }));
    }
  }, []);
  useEffect(() => {
    if (!isActiveView || workspaceMode !== 'servers' || !selectedProfile || selectedProfile.hostKeyStatus !== 'trusted') return;
    if (!systemInfoRequested.current.has(selectedProfile.id)) void requestSystemInfo(selectedProfile);
  }, [isActiveView, workspaceMode, selectedProfile, requestSystemInfo]);
  const selectedFileTab = selectedProfile ? tabs.find((tab): tab is FileTab => tab.kind === 'files' && tab.profile.id === selectedProfile.id) ?? null : null;
  const selectedFileTabId = selectedFileTab?.uid;
  const updateSelectedRemotePath = useCallback((path: string) => {
    if (!selectedFileTabId) return;
    setTabs((current) => current.map((item) => item.uid === selectedFileTabId && item.kind === 'files' ? { ...item, initialPath: path } : item));
  }, [selectedFileTabId]);
  const reportSftpError = useCallback((message: string | null) => {
    if (!message) return;
    setLogEntries((items) => [...items.slice(-99), { id: logSeq.current++, time: new Date().toLocaleTimeString('pt-BR'), level: 'error', message }]);
    onError(message);
  }, [onError]);

  return (
    <section className={`ssh ssh-moba-layout${workspaceMode !== 'servers' ? ' ssh-workspace-mode' : ''}`}>
      {workspaceMode === 'servers' && <aside className="ssh-side ssh-navigator" aria-label="Navegador de servidores SSH">
        <form className="ssh-quick-connect" onSubmit={(e) => { e.preventDefault(); startNewProfile(quickHost); setQuickHost(''); }}>
          <label htmlFor="ssh-quick-host">Conexão rápida</label>
          <div className="ssh-quick-row"><input id="ssh-quick-host" value={quickHost} onChange={(e) => setQuickHost(e.target.value)} placeholder="IP ou hostname do servidor" autoComplete="off" />
            <button type="submit" disabled={!quickHost.trim()} title="Configurar novo servidor">＋</button></div>
        </form>
        <div className="ssh-search-wrap"><input type="search" aria-label="Filtrar servidores SSH" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filtrar nome, IP ou usuário…" /></div>

        <div className="ssh-tree" role="tree" aria-label="Servidores salvos">
          <div className="ssh-tree-heading"><span className="ssh-tree-caret" aria-hidden>▾</span><span className="ssh-folder-icon" aria-hidden>▰</span><strong>Meus servidores</strong><span className="ssh-count">{profiles.length}</span></div>
          {visibleProfiles.length === 0 ? <p className="ssh-list-empty">{profiles.length ? 'Nenhum servidor corresponde à busca.' : 'Nenhum servidor salvo. Informe um IP ou hostname acima para cadastrar.'}</p> : (
            <ul className="ssh-server-list plain">
              {visibleProfiles.map((profile) => {
                const selected = selectedProfileId === profile.id;
                const status = availability.status(profile.id);
                const connectedCount = tabs.filter((tab) => tab.profile.id === profile.id).length;
                return <li key={profile.id} data-availability={status} className={`ssh-server-item${selected ? ' selected' : ''}`} role="treeitem" aria-selected={selected}>
                  <button className="ssh-server-select" onClick={() => selectServer(profile)} onDoubleClick={() => {
                    const existingTerminal = tabs.find((tab): tab is TerminalTab => tab.kind === 'terminal' && tab.profile.id === profile.id && (tab.state === 'conectado' || tab.state === 'Conectando…'));
                    if (existingTerminal) { setActive(existingTerminal.uid); return; }
                    connect(profile);
                  }} title="Clique para abrir os arquivos quando conectado; duplo clique para conectar">
                    <span className="ssh-server-icon" title={availabilityLabels[status]}>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="3" width="18" height="14" rx="2" /><path d="M8 21h8m-4-4v4" />
                        <path d={status === 'online' ? 'M8 10l3 3 5-6' : status === 'offline' ? 'M9 7l6 6m0-6-6 6' : 'M9 10h6'} />
                      </svg>
                    </span><span className="ssh-server-copy"><strong>{displayName(profile)}</strong><small>{profile.username}@{profile.host}:{profile.port}</small></span>
                    <span className="ssh-availability" title="Disponibilidade do serviço SSH">{availabilityLabels[status]}</span>
                    {connectedCount > 0 && <span className="ssh-session-count">{connectedCount}</span>}
                  </button>
                  <div className="ssh-server-actions">
                    <button className="ssh-icon-action connect" disabled={busy} onClick={() => connect(profile)} aria-label={`Conectar ${displayName(profile)}`} title="Abrir terminal SSH">▶</button>
                    <button className="ssh-icon-action sftp" disabled={busy} onClick={() => openFiles(profile)} aria-label={`Abrir arquivos ${displayName(profile)}`} title="Gerenciador de arquivos SFTP">▤</button>
                    <button className="ssh-icon-action" disabled={busy} onClick={() => verify(profile, 'none')} aria-label={`Verificar chave de ${displayName(profile)}`} title={profile.hostKeyStatus === 'trusted' ? 'Chave confirmada' : 'Chave pendente'} data-trust={profile.hostKeyStatus}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="8" cy="8" r="5" /><path d="M12 12l9 9m-4-4 3-3m-6 0 2-2" /></svg>
                    </button>
                    <button className="ssh-icon-action" disabled={busy} onClick={() => setForm({ id: profile.id, name: profile.name, nameMode: 'custom', host: profile.host, port: String(profile.port), username: profile.username, authType: profile.authType, secret: '', passphrase: '', credentialId: '' })} aria-label={`Editar ${displayName(profile)}`} title="Editar">✎</button>
                    <button className="ssh-icon-action remove" disabled={busy} onClick={() => setToDelete(profile)} aria-label={`Remover ${displayName(profile)}`} title="Remover">×</button>
                  </div>

                </li>;
              })}
            </ul>
          )}
        </div>

        {form && (
          <form className="form one ssh-profile-form" onSubmit={submit} aria-label="Perfil SSH">
            <div className="ssh-form-heading"><h4>{form.id ? 'Editar servidor' : 'Novo servidor SSH'}</h4><button type="button" className="ssh-form-close" onClick={() => setForm(null)} aria-label="Fechar formulário">×</button></div>
            <label>Nome<input value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value, nameMode: 'custom' })} placeholder="Automático: IP ou hostname" /></label>
            <small className="ssh-auto-name-hint">Deixe vazio para usar automaticamente o IP ou hostname informado.</small>
            <label>Host (nome ou IP)<input required value={form.host} onChange={(e) => changeHost(e.target.value)} autoComplete="off" /></label>
            <label>Porta<input required inputMode="numeric" value={form.port} onChange={(e) => set({ port: e.target.value })} /></label>
            <label>Credencial salva
              <select aria-label="Credencial salva" value={form.credentialId} onChange={(e) => {
                const found = credentials.find((credential) => credential.id === e.target.value);
                set({ credentialId: e.target.value, ...(found ? { username: found.username, authType: found.authType, secret: '', passphrase: '' } : {}) });
              }}>
                <option value="">Informar usuário e segredo manualmente</option>
                {credentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.label} — {credential.username}</option>)}
              </select>
              <button type="button" className="ssh-inline-create" onClick={() => setCredentialForm({ ...EMPTY_CREDENTIAL })}>＋ Cadastrar credencial no cofre</button>
            </label>
            <label>Usuário<input required value={form.username} readOnly={Boolean(form.credentialId)} onChange={(e) => set({ username: e.target.value })} autoComplete="off" /></label>
            <label>Autenticação<select aria-label="Autenticação" value={form.authType} disabled={Boolean(form.credentialId)} onChange={(e) => set({ authType: e.target.value as 'password' | 'key' })}><option value="password">Senha</option><option value="key">Chave privada</option></select></label>
            {form.credentialId ? <p className="ssh-vault-note">✓ O segredo será recuperado diretamente do cofre criptografado. Ele não será exibido nesta tela.</p> : form.authType === 'password'
              ? <label>Senha{form.id && ' (vazio = manter)'}<input type="password" autoComplete="new-password" required={!form.id} value={form.secret} onChange={(e) => set({ secret: e.target.value })} /></label>
              : <><label>Chave privada (cole o conteúdo){form.id && ' (vazio = manter)'}<textarea required={!form.id} value={form.secret} onChange={(e) => set({ secret: e.target.value })} spellCheck={false} /></label>
                <label>Passphrase da chave (se houver)<input type="password" autoComplete="new-password" value={form.passphrase} onChange={(e) => set({ passphrase: e.target.value })} /></label></>}
            <div className="actions ssh-form-actions"><button type="button" onClick={() => setForm(null)}>Cancelar</button><button className="primary" type="submit" disabled={busy}>Salvar</button></div>
          </form>
        )}
        <div className="ssh-nav-footer"><span><i className="ssh-footer-dot" /> {profiles.length} servidor(es)</span><span>{tabs.length} sessão(ões)</span></div>
      </aside>}

      <div className={`ssh-main ssh-workspace ssh-view-${workspaceMode}`}>
        {tabs.some((tab) => tab.kind === 'terminal') && (
          <nav ref={tabStrip.ref} onKeyDown={tabStripKey} className="ssh-session-tabs" role="tablist" aria-label="Servidores conectados">
            {tabs.filter((tab): tab is TerminalTab => tab.kind === 'terminal').map((tab) => {
              const selected = active === tab.uid;
              const statusClass = tab.state === 'conectado' ? 'connected' : tab.state === 'Conectando…' ? 'connecting' : 'disconnected';
              return (
                <div className={`tab-wrap${selected ? ' active' : ''}`} key={tab.uid} onMouseDown={e=>{if(e.button===1)e.preventDefault();}} onAuxClick={e=>{if(e.button===1){e.preventDefault();closeTab(tab.uid);}}}>
                  <button type="button" role="tab" aria-selected={selected} aria-label={`Servidor conectado ${displayName(tab.profile)}`}
                    title={`${displayName(tab.profile)} — ${tab.profile.host} — ${tab.state}`}
                    onClick={() => {
                      const nextMode = workspaceMode === 'sftp' ? 'sftp' : 'workspace';
                      setActive(tab.uid);
                      setSelectedProfileId(tab.profile.id);
                      if (nextMode === 'sftp') {
                        void run(async () => {
                          await ensureFileSession(tab.profile);
                          onWorkspaceModeChange('sftp');
                        });
                      } else {
                        onWorkspaceModeChange('workspace');
                      }
                    }}>
                    <span className={`ssh-tab-status ${statusClass}`} aria-hidden="true" />
                    <strong>{displayName(tab.profile)}</strong><small>{tab.profile.host}</small>
                  </button>
                  <button type="button" className="x" aria-label={`Fechar sessão ${displayName(tab.profile)}`} onClick={() => closeTab(tab.uid)}>×</button>
                </div>
              );
            })}
          </nav>
        )}

        {selectedProfile && (() => {
          const terminal = tabs.find((tab): tab is TerminalTab => tab.kind === 'terminal' && tab.profile.id === selectedProfile.id);
          const files = tabs.find((tab): tab is FileTab => tab.kind === 'files' && tab.profile.id === selectedProfile.id);
          return <div className="ssh-connected-workspace" style={{ display: workspaceMode === 'workspace' ? 'flex' : 'none' }}>
            {files ? <SftpSidebarList profile={files.profile} sessionId={files.sessionId} initialPath={files.initialPath}
              onPathChange={updateSelectedRemotePath}
              onOpenFile={(entry) => openRemoteFile(files.sessionId, entry)} onError={reportSftpError} />
              : <aside className="ssh-remote-sidebar"><p className="ssh-remote-empty">Preparando navegador de arquivos…</p></aside>}
            <section className="ssh-terminal-workspace" aria-label={`Terminal SSH de ${displayName(selectedProfile)}`}>
              {tabs.filter((tab): tab is TerminalTab => tab.kind === 'terminal').map((terminalTab) => <TerminalPane key={terminalTab.uid} profile={terminalTab.profile}
                visible={workspaceMode === 'workspace' && terminalTab.profile.id === selectedProfile.id} onState={(state, info, sessionId) => {
                  addLog(state === 'connected' ? `Terminal conectado: ${info}` : `Terminal ${state}: ${info}`, state === 'error' ? 'error' : 'info');
                  setTabs((current) => current.map((item) => item.uid === terminalTab.uid && item.kind === 'terminal'
                    ? { ...item, sessionId, state: state === 'connected' ? 'conectado' : state === 'closed' ? 'encerrado' : `erro: ${info.slice(0, 40)}` } : item));
                }} />)}
              {!terminal && <Empty title="Terminal não iniciado">Conecte-se novamente ao servidor para abrir o terminal SSH.</Empty>}
            </section>
          </div>;
        })()}

        {workspaceMode === 'workspace' && !selectedProfile && <Empty title="Selecione um servidor SSH">Abra Servidores e escolha um perfil para iniciar uma sessão de terminal.</Empty>}

        {workspaceMode === 'sftp' && !selectedProfile && <Empty title="Selecione um servidor SSH">Abra Servidores e escolha um perfil para acessar o Gerenciador SFTP.</Empty>}

        {workspaceMode === 'sftp' && selectedProfile && (() => {
          const files = tabs.find((tab): tab is FileTab => tab.kind === 'files' && tab.profile.id === selectedProfile.id);
          return files ? <div className="ssh-sftp-tab ssh-sftp-full"><SftpFileManager profile={files.profile} sessionId={files.sessionId} initialPath={files.initialPath}
            onPathChange={(path) => setTabs((current) => current.map((item) => item.uid === files.uid && item.kind === 'files' ? { ...item, initialPath: path } : item))}
            onOpenFile={(entry) => openRemoteFile(files.sessionId, entry)} onChanged={() => addLog('Lista SFTP atualizada')}
            onClose={() => onWorkspaceModeChange('workspace')} onError={(message) => { if (message) addLog(message, 'error'); onError(message); }}
            onNotice={(message) => { addLog(message); onNotice(message); }} /></div> : <Empty title="SFTP não conectado">Abra uma sessão SSH primeiro e selecione Gerenciador de arquivos SFTP.</Empty>;
        })()}

        {workspaceMode === 'servers' && (selectedProfile ? (() => {
          const infoState = systemInfo[selectedProfile.id];
          const info = infoState?.status === 'ready' ? infoState.data : null;
          const bytes = (value: number | null) => {
            if (value === null) return '—';
            const units = ['B', 'KB', 'MB', 'GB', 'TB'];
            let size = value;
            let unit = 0;
            while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
            return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
          };
          const uptime = (seconds: number | null) => {
            if (seconds === null) return '—';
            const days = Math.floor(seconds / 86400);
            const hours = Math.floor((seconds % 86400) / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            return [days ? `${days}d` : '', hours ? `${hours}h` : '', `${minutes}min`].filter(Boolean).join(' ');
          };
          const metric = (label: string, value: string, detail?: string) => <div className="ssh-info-metric" key={label}>
            <span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}
          </div>;
          return <section className="ssh-server-details" aria-label={`Dados do servidor ${displayName(selectedProfile)}`}>
            <header className="ssh-server-details-head">
              <div><span className="ssh-eyebrow">INFORMAÇÕES DO SERVIDOR</span>
                <span className="ssh-availability-detail" data-availability={availability.status(selectedProfile.id)}>SSH · {availabilityLabels[availability.status(selectedProfile.id)]}</span><h2>{info?.hostname ?? displayName(selectedProfile)}</h2>
                <p>{selectedProfile.username}@{selectedProfile.host}:{selectedProfile.port}</p></div>
              <button type="button" disabled={infoState?.status === 'loading'} onClick={() => { availability.refresh(); void requestSystemInfo(selectedProfile, true); }}>
                {infoState?.status === 'loading' ? 'Consultando…' : '↻ Atualizar dados'}
              </button>
            </header>
            {selectedProfile.hostKeyStatus !== 'trusted'
              ? <p className="ssh-info-message">Confirme a chave SSH deste servidor antes de consultar as informações do sistema.</p>
              : infoState?.status === 'loading' || !infoState
                ? <p className="ssh-info-message">Consultando informações reais do servidor por SSH…</p>
                : infoState.status === 'error'
                  ? <div className="ssh-info-error" role="alert">{infoState.message}
                      <button type="button" onClick={() => { availability.refresh(); void requestSystemInfo(selectedProfile, true); }}>Tentar novamente</button>
                    </div>
                  : <>
                    <div className="ssh-info-metrics">
                      {metric('Sistema operacional', info!.operatingSystem, `Kernel ${info!.kernel}`)}
                      {metric('Processador', info!.cpuModel, info!.cpuCores === null ? 'Núcleos não informados' : `${info!.cpuCores} núcleo(s)`)}
                      {metric('Memória total', bytes(info!.memoryTotalBytes), `${bytes(info!.memoryAvailableBytes)} disponível`)}
                      {metric('Disco raiz', bytes(info!.rootTotalBytes), `${bytes(info!.rootAvailableBytes)} livre`)}
                    </div>
                    <dl className="ssh-info-details">
                      <div><dt>Hostname</dt><dd>{info!.hostname}</dd></div>
                      <div><dt>Arquitetura</dt><dd>{info!.architecture}</dd></div>
                      <div><dt>Tempo ligado</dt><dd>{uptime(info!.uptimeSeconds)}</dd></div>
                      <div><dt>Chave SSH</dt><dd>{selectedProfile.hostKeyStatus === 'trusted' ? 'Confirmada' : 'Pendente'}</dd></div>
                    </dl>
                  </>}
          </section>;
        })() : <Empty title="Nenhum servidor SSH cadastrado">Use a conexão rápida para adicionar um IP ou hostname, ou clique em + para criar um perfil.</Empty>)}

        <section className={logVisible ? 'ssh-log-panel' : 'ssh-log-panel is-collapsed'} aria-label={logVisible ? 'Log de atividades' : 'Barra de status'}>
          <header className="ivm-status">
            {monitored?.sessionId
              ? <SshMonitor key={monitored.sessionId} sessionId={monitored.sessionId} host={monitored.profile.host} profileName={displayName(monitored.profile)} username={monitored.profile.username} />
              : <strong>Log de atividades</strong>}
            <div className="ivm-log-actions">
              <button type="button" aria-expanded={logVisible} aria-label={logVisible ? 'Ocultar log' : 'Mostrar log'} onClick={() => setLogVisible(v => !v)}>
                {logVisible ? 'Ocultar log' : 'Mostrar log'} <b>{logEntries.length}</b>
              </button>
              {logVisible && <button type="button" onClick={() => setLogEntries([])}>Limpar</button>}
            </div>
          </header>
          {logVisible && (
            <div className="ssh-log-lines" role="log" aria-live="polite">{logEntries.length === 0 ? <p>Aguardando eventos de conexão e transferência…</p> : logEntries.map((entry) => <div key={entry.id} className={`ssh-log-line ${entry.level}`}><time>{entry.time}</time><span>{entry.level === 'error' ? 'ERRO' : 'INFO'}</span><p>{entry.message}</p></div>)}</div>
          )}
        </section>
      </div>

      {credentialForm && <div className="ssh-modal-backdrop"><form className="ssh-credential-dialog" role="dialog" aria-modal="true" aria-label="Credencial SSH" onSubmit={saveCredential}>
        <div className="ssh-credential-dialog-head"><div><span className="ssh-eyebrow">COFRE CRIPTOGRAFADO</span><h3>{credentialForm.id ? 'Editar credencial' : 'Nova credencial'}</h3></div><button type="button" onClick={() => setCredentialForm(null)} aria-label="Fechar">×</button></div>
        <p>Cadastre uma identidade para reutilizar em vários servidores. Senhas e chaves são armazenadas pelo cofre seguro do sistema operacional.</p>
        <label>Nome da credencial<input required maxLength={80} value={credentialForm.label} onChange={(e) => setCredentialForm({ ...credentialForm, label: e.target.value })} placeholder="Ex.: Administrador Linux" /></label>
        <label>Usuário<input required maxLength={64} value={credentialForm.username} onChange={(e) => setCredentialForm({ ...credentialForm, username: e.target.value })} placeholder="root, ubuntu, admin…" /></label>
        <label>Tipo de autenticação<select value={credentialForm.authType} onChange={(e) => setCredentialForm({ ...credentialForm, authType: e.target.value as 'password' | 'key', secret: '', passphrase: '' })}><option value="password">Senha</option><option value="key">Chave privada SSH</option></select></label>
        {credentialForm.authType === 'password' ? <label>Senha{credentialForm.id && ' (vazio = manter)'}<input type="password" autoComplete="new-password" required={!credentialForm.id || credentialForm.authType !== credentialForm.originalAuthType} value={credentialForm.secret} onChange={(e) => setCredentialForm({ ...credentialForm, secret: e.target.value })} /></label>
          : <><label>Chave privada{credentialForm.id && ' (vazio = manter)'}<textarea required={!credentialForm.id || credentialForm.authType !== credentialForm.originalAuthType} value={credentialForm.secret} onChange={(e) => setCredentialForm({ ...credentialForm, secret: e.target.value })} spellCheck={false} /></label>
            <label>Passphrase (se houver){credentialForm.id && ' — vazio mantém a atual'}<input type="password" autoComplete="new-password" value={credentialForm.passphrase} onChange={(e) => setCredentialForm({ ...credentialForm, passphrase: e.target.value })} /></label></>}
        <div className="actions"><button type="button" onClick={() => setCredentialForm(null)}>Cancelar</button><button className="primary" disabled={busy} type="submit">Salvar no cofre</button></div>
      </form></div>}

      {probe && <ConfirmDialog title={probe.key.trust === 'changed' ? 'ATENÇÃO: a chave do host MUDOU' : 'Confiar na chave deste servidor?'}
        confirmLabel={probe.key.trust === 'trusted' ? 'Fechar' : 'Confiar nesta chave'}
        summary={[[ 'Servidor', `${probe.profile.host}:${probe.profile.port}` ], [ 'Tipo da chave', probe.key.keyType ], [ 'Impressão digital', probe.key.fingerprint ],
          ...(probe.key.previousFingerprint ? [['Confirmada antes', probe.key.previousFingerprint] as [string, string]] : []),
          [ 'Como conferir', 'No servidor: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub (ou rsa/ecdsa). Só confie se for igual.' ]]}
        onCancel={() => setProbe(null)} onConfirm={() => {
          const current = probe; setProbe(null);
          const proceed = (profile: SshProfileDTO) => { if (current.then === 'terminal') { addTerminalTab(profile); void run(async () => { await ensureFileSession(profile); onWorkspaceModeChange('workspace'); }); } else if (current.then === 'files') { void run(async () => { await ensureFileSession(profile); onWorkspaceModeChange('sftp'); }); } };
          if (current.key.trust === 'trusted') { proceed(current.profile); return; }
          void run(async () => { const updated = await unwrap(window.ivm.trustSshHostKey({ id: current.profile.id, fingerprint: current.key.fingerprint }));
            onNotice('Chave do host confirmada.'); await load(); if (current.then !== 'none') proceed(updated); });
        }} />}
      {toDelete && <ConfirmDialog title="Remover perfil SSH?" confirmLabel="Remover"
        summary={[[ 'Perfil', displayName(toDelete) ], [ 'Servidor', `${toDelete.username}@${toDelete.host}:${toDelete.port}` ], [ 'Impacto', 'Remove o perfil e a senha/chave salva. Nada muda no servidor.' ]]}
        onCancel={() => setToDelete(null)} onConfirm={() => { const current = toDelete; setToDelete(null); void run(async () => { await unwrap(window.ivm.deleteSshProfile(current.id)); await load(); }); }} />}
    </section>
  );
}
