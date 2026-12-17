import { PLATFORM_LABELS } from '@ivm/core';
import type { DashboardDTO } from '@ivm/shared';
import { Empty, StatusBadge } from '../components';

const fmt = (n: number) => new Intl.NumberFormat('pt-BR').format(n);
const METRIC_LABELS = { cpu: 'CPU', memory: 'Memória', storage: 'Armazenamento' } as const;

export function DashboardView({ data, onGoToConnections }: { data: DashboardDTO | null; onGoToConnections: () => void }) {
  if (!data || data.connections.length === 0) {
    return (
      <Empty title="Nenhuma conexão cadastrada">
        <p>Cadastre um servidor para ver o estado das conexões, as máquinas virtuais e as métricas.</p>
        <button className="primary" onClick={onGoToConnections}>Adicionar conexão</button>
      </Empty>
    );
  }
  const { vmCounts: c } = data;
  return (
    <section>
      <h2>Painel</h2>
      <div className="cards">
        {([['Ligadas', c.on], ['Desligadas', c.off], ['Suspensas', c.suspended], ['Indisponíveis', c.unknown]] as const).map(([l, n]) => (
          <div className="card" key={l}><span className="card-n">{fmt(n)}</span><span>{l}</span></div>
        ))}
      </div>
      <h3>Conexões</h3>
      <ul className="plain">
        {data.connections.map((x) => (
          <li key={x.id}>{x.name} <small>({PLATFORM_LABELS[x.platform]})</small> <StatusBadge status={x.status} /></li>
        ))}
      </ul>
      <h3>Recursos</h3>
      {data.metrics.length === 0 ? <p className="muted">Nenhuma métrica fornecida.</p> : (
        <table>
          <thead><tr><th>Recurso</th><th>Usado</th><th>Total</th><th>Fonte</th><th>Coletado em</th></tr></thead>
          <tbody>
            {data.metrics.map((m) => (
              <tr key={m.name}>
                <td>{METRIC_LABELS[m.name]}</td>
                <td>{fmt(m.used)} {m.unit}</td><td>{fmt(m.total)} {m.unit}</td>
                <td>{m.source}{m.estimated ? ' (estimado)' : ''}</td>
                <td>{new Date(m.timestamp).toLocaleString('pt-BR')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
