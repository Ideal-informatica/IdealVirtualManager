import { useCallback, useEffect, useState } from 'react';
import type { SnapshotDTO, VmDTO } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog } from '../components';

interface Props {
  connectionId: string; vm: VmDTO; canWrite: boolean;
  onClose: () => void; onNotice: (m: string) => void; onError: (m: string | null) => void;
}

export function SnapshotsDialog({ connectionId, vm, canWrite, onClose, onNotice, onError }: Props) {
  const [list, setList] = useState<SnapshotDTO[] | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ kind: 'revert' | 'delete'; snap: SnapshotDTO } | null>(null);
  const ref = { connectionId, vmId: vm.id };

  const load = useCallback(async () => {
    try { setList(await unwrap(window.ivm.listSnapshots(ref))); } catch (e) { onError(errorMessage(e)); setList([]); }
  }, [connectionId, vm.id]);
  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<{ message: string }>) => {
    setBusy(true); onError(null);
    try { onNotice((await fn()).message); await load(); } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <div className="overlay">
      <div className="dialog wide" role="dialog" aria-labelledby="snap-title">
        <h3 id="snap-title">Snapshots de {vm.name}</h3>
        {list === null ? <p>Carregando…</p> : list.length === 0 ? <p className="muted">Nenhum snapshot.</p> : (
          <table>
            <thead><tr><th>Nome</th><th>Descrição</th><th>Criado em</th>{canWrite && <th>Ações</th>}</tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td>{s.parentId ? '↳ ' : ''}{s.name}</td><td>{s.description || '—'}</td>
                  <td>{s.createdAt ? new Date(s.createdAt).toLocaleString('pt-BR') : '—'}</td>
                  {canWrite && (
                    <td className="row-actions">
                      <button disabled={busy} onClick={() => setPending({ kind: 'revert', snap: s })}>Reverter</button>
                      <button className="danger" disabled={busy} onClick={() => setPending({ kind: 'delete', snap: s })}>Excluir</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canWrite ? (
          <form className="form" aria-label="Novo snapshot" onSubmit={(e) => {
            e.preventDefault();
            void run(async () => { const r = await unwrap(window.ivm.createSnapshot({ ...ref, name, description: desc })); setName(''); setDesc(''); return r; });
          }}>
            <label>Nome<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Descrição<input value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
            <button className="primary" type="submit" disabled={busy}>Criar snapshot</button>
          </form>
        ) : <p className="muted">Conexão em modo somente leitura: criar, reverter e excluir estão desativados.</p>}
        <div className="actions"><button onClick={onClose}>Fechar</button></div>
      </div>
      {pending && (
        <ConfirmDialog
          title={pending.kind === 'revert' ? 'Reverter para este snapshot?' : 'Excluir este snapshot?'}
          summary={[['Máquina virtual', vm.name], ['Snapshot', pending.snap.name],
            ['Impacto', pending.kind === 'revert' ? 'O estado atual da VM será DESCARTADO e substituído pelo do snapshot.' : 'O snapshot será removido e seus dados consolidados. Não há como desfazer.']]}
          confirmLabel={pending.kind === 'revert' ? 'Reverter' : 'Excluir'}
          requireAck="Entendo que esta ação não pode ser desfeita"
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const p = pending; setPending(null);
            void run(() => unwrap(p.kind === 'revert'
              ? window.ivm.revertSnapshot({ ...ref, snapshotId: p.snap.id, confirmed: true })
              : window.ivm.deleteSnapshot({ ...ref, snapshotId: p.snap.id, confirmed: true })));
          }}
        />
      )}
    </div>
  );
}
