import { useState, type FormEvent } from 'react';
import { DEFAULT_PORTS, PLATFORMS, PLATFORM_LABELS, type PlatformType } from '@ivm/core';
import type { CertificateProbeDTO, ConnectionDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog, Empty, StatusBadge } from '../components';

interface Props {
  onDocker: () => void;
  connections: ConnectionDTO[];
  onChanged: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function ConnectionsView({ onDocker, connections, onChanged, onError }: Props) {
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<PlatformType>('esxi');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(String(DEFAULT_PORTS.esxi));
  const [username, setUsername] = useState('root');
  const [secret, setSecret] = useState('');
  const [cert, setCert] = useState<CertificateProbeDTO | null>(null);
  const [readOnly, setReadOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toDelete, setToDelete] = useState<ConnectionDTO | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); onError(null);
    try { await fn(); await onChanged(); } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await unwrap(window.ivm.createConnection({
        name, platform, host, port: Number(port), readOnly, ...(username ? { username } : {}), ...(secret ? { secret } : {}),
      }));
      setName(''); setHost(''); setSecret(''); // o segredo não permanece na memória da interface
      setNotice('Conexão salva. Agora clique em "Verificar certificado" para confiar no host antes de conectar.');
    });
  };

  const verify = (c: ConnectionDTO) => void run(async () => { setCert(await unwrap(window.ivm.probeCertificate(c.id))); });

  const test = (c: ConnectionDTO) => void run(async () => {
    const r = await unwrap(window.ivm.testConnection(c.id));
    setNotice(`${c.name}: ${r.message}`);
  });

  return (
    <section>
      <h2>Conexões</h2>
      {notice && <p className="notice" role="status">{notice}</p>}

      <form className="form" onSubmit={submit} aria-label="Nova conexão">
        <label>Nome<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Plataforma
          <select value={platform} onChange={(e) => { if (e.target.value === 'docker') { onDocker(); return; } const p = e.target.value as PlatformType; setPlatform(p); setPort(String(DEFAULT_PORTS[p])); }}>
            {PLATFORMS.map((p) => p === 'workstation' ? <option key="docker" value="docker">Docker via SSH</option> : <option key={p} value={p}>{PLATFORM_LABELS[p]}</option>)}
          </select>
        </label>
        <label>Host (nome ou IP)<input required value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" /></label>
        <label>Porta<input required inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} /></label>
        <label>Usuário<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" /></label>
        <label>Senha ou token
          <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> Somente leitura (recomendado)
        </label>
        <button className="primary" type="submit" disabled={busy}>Adicionar conexão</button>
      </form>

      {connections.length === 0 ? <Empty title="Nenhuma conexão cadastrada" /> : (
        <table>
          <thead><tr><th>Nome</th><th>Plataforma</th><th>Endereço / usuário</th><th>Modo</th><th>Certificado</th><th>Estado</th><th>Ações</th></tr></thead>
          <tbody>
            {connections.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td><td>{PLATFORM_LABELS[c.platform]}</td><td>{c.host}:{c.port}{c.username ? ` (${c.username})` : ''}</td>
                <td>{c.readOnly ? 'Somente leitura' : 'Leitura e escrita'}</td>
                <td>{c.tlsStatus === 'trusted' ? 'Confirmado' : 'Pendente'} <button disabled={busy} onClick={() => verify(c)}>{c.tlsStatus === 'trusted' ? 'Rever' : 'Verificar certificado'}</button></td>
                <td><StatusBadge status={c.status} />{!c.enabled && ' (desativada)'}</td>
                <td className="row-actions">
                  <button disabled={busy || !c.enabled} onClick={() => test(c)}>Testar</button>
                  <button disabled={busy} onClick={() => void run(async () => { await unwrap(window.ivm.updateConnection({ id: c.id, enabled: !c.enabled })); })}>
                    {c.enabled ? 'Desativar' : 'Ativar'}
                  </button>
                  <button className="danger" disabled={busy} onClick={() => setToDelete(c)}>Remover</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {cert && (
        <div className="overlay">
          <div className="dialog wide" role="alertdialog" aria-labelledby="cert-title">
            <h3 id="cert-title">Certificado apresentado pelo host</h3>
            {cert.trust === 'changed' && <p className="warn" role="alert">ATENÇÃO: este certificado é DIFERENTE do que você confirmou antes. Só continue se você trocou o certificado do host de propósito.</p>}
            {cert.trust === 'trusted' && <p className="notice">Este é o certificado já confirmado para esta conexão.</p>}
            <dl>
              <div><dt>Assunto</dt><dd>{cert.subject}</dd></div>
              <div><dt>Emissor</dt><dd>{cert.issuer}{cert.selfSigned ? ' (autoassinado)' : ''}</dd></div>
              <div><dt>Válido</dt><dd>{cert.validFrom} até {cert.validTo}</dd></div>
              <div><dt>SHA-256</dt><dd className="fp">{cert.fingerprintSha256}</dd></div>
              <div><dt>SHA-1</dt><dd className="fp">{cert.fingerprintSha1}</dd></div>
            </dl>
            <p className="muted">Compare com a impressão digital (thumbprint) que o vSphere Client mostra para este host. Só confie se for igual.</p>
            <div className="actions">
              <button onClick={() => setCert(null)}>Cancelar</button>
              {cert.trust !== 'trusted' && (
                <button className="primary" disabled={busy} onClick={() => {
                  const c = cert; setCert(null);
                  void run(async () => { await unwrap(window.ivm.trustCertificate({ id: c.connectionId, fingerprintSha256: c.fingerprintSha256 })); setNotice('Certificado confirmado. Você já pode testar a conexão.'); });
                }}>Confiar neste certificado</button>
              )}
            </div>
          </div>
        </div>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Remover conexão?"
          summary={[['Nome', toDelete.name], ['Plataforma', PLATFORM_LABELS[toDelete.platform]], ['Endereço', `${toDelete.host}:${toDelete.port}`],
            ['Impacto', 'Remove a conexão e a credencial salva. Nenhuma máquina virtual é alterada.']]}
          confirmLabel="Remover"
          onCancel={() => setToDelete(null)}
          onConfirm={() => { const c = toDelete; setToDelete(null); void run(async () => { await unwrap(window.ivm.deleteConnection(c.id)); }); }}
        />
      )}
    </section>
  );
}
