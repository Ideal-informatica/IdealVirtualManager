import { useState } from 'react';
import type { EsxiDatastore, EsxiDeploymentOptions, Network } from '@ivm/core';
import type { EsxiPackageSelection } from '@ivm/shared';
import './datastore.css';

export function datastoreBytes(n: number | null) {
  return n === null ? '—' : n < 1024 ? n + ' B' : n < 1024 ** 2 ? (n / 1024).toFixed(1) + ' KB' : n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(1) + ' MB' : (n / 1024 ** 3).toFixed(2) + ' GB';
}

interface Props {
  source: EsxiPackageSelection;
  serverName: string;
  stores: EsxiDatastore[];
  networks: Network[];
  preferredDestination?: string;
  locked?: boolean;
  onCancel: () => void;
  onDeploy: (options: EsxiDeploymentOptions) => void;
}

/** Shared form for local imports and datastore-resident backups. */
export function EsxiDeploymentDialog({ source, serverName, stores, networks, preferredDestination, locked, onCancel, onDeploy }: Props) {
  const accessible = stores.filter(s => s.accessible);
  const [name, setName] = useState(source.name.replace(/\.(?:vmx|ovf|ova)$/i, ''));
  const [destination, setDestination] = useState(accessible.some(s => s.id === preferredDestination) ? preferredDestination! : accessible.length === 1 ? accessible[0]!.id : '');
  const [ignoreIso,setIgnoreIso]=useState(true);
  const [provisioning, setProvisioning] = useState<'thin'|'thick'>('thin');
  const [mapping,setMapping] = useState<Record<string,string>>(() => Object.fromEntries(source.networks.map(n => [n, networks.find(l => l.name === n)?.id ?? (networks.length === 1 ? networks[0]!.id : '')])));
  const remoteVmx = source.origin === 'datastore' && source.format === 'vmx';
  const local = source.origin === 'local';
  const title = local ? source.format === 'vmx' ? 'Importar backup VMX' : 'Importar ' + source.format.toUpperCase() : 'Implantar máquina virtual';
  const ready = !!name.trim() && (remoteVmx ? !!source.datastoreId : accessible.some(s => s.id === destination)) && source.networks.every(n => networks.some(net => net.id === mapping[n]));
  function deploy() {
    if (!ready || locked) return;
    if (!window.confirm('Implantar ' + name.trim() + ' em ' + serverName + '?\n' + (remoteVmx ? 'Registrar o VMX na pasta atual, sem copiar os arquivos.' : source.format === 'vmx' ? 'Enviar a pasta de backup e registrar a VM.' : 'Importar o appliance no datastore de destino.') + '\nA máquina permanecerá desligada.')) return;
    onDeploy({ name: name.trim(), datastoreId: remoteVmx ? source.datastoreId! : destination, provisioning, ...(source.format==='vmx'?{}:{ignoreIso}), networks: source.networks.map(n => ({ source:n, networkId:mapping[n]! })) });
  }
  return <div className="ds-overlay"><section role="dialog" aria-modal="true" aria-label={title} className="ds-deploy">
    <header><h3>{title}</h3><button aria-label="Fechar implantação" onClick={onCancel}>×</button></header>
    <div className="ds-source"><strong>{source.name}</strong><small>{local ? 'Computador local' : source.path} · {source.format.toUpperCase()} · {serverName}</small></div>
    <label>Nome da máquina<input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={80} disabled={locked}/></label>
    {remoteVmx ? <p>Registrar os arquivos onde estão, sem copiar ou substituir o backup.</p> : <label>Datastore de destino<select value={destination} onChange={e => setDestination(e.target.value)} disabled={locked}><option value="">Selecionar</option>{accessible.map(s => <option key={s.id} value={s.id}>{s.name} ({datastoreBytes(s.freeSpace)} livres)</option>)}</select></label>}
    {!remoteVmx && !accessible.length && <p role="alert">Nenhum datastore disponível para receber a máquina.</p>}
    {source.format === 'vmx' && local && <p className="warn">A pasta que contém o VMX e seus discos será copiada para uma nova pasta no datastore. Use um backup completo de uma VM desligada.</p>}
    {source.format !== 'vmx' && <><label>Provisionamento de discos<select value={provisioning} onChange={e => setProvisioning(e.target.value as 'thin'|'thick')} disabled={locked}><option value="thin">Thin (dinâmico)</option><option value="thick">Thick (pré-alocado)</option></select></label>
      <label className="ds-iso-option"><input type="checkbox" checked={ignoreIso} onChange={e=>setIgnoreIso(e.target.checked)} disabled={locked}/> Ignorar mídias ISO de CD/DVD</label>
      <small className="muted">Evita referências a ISOs indisponíveis. As unidades CD/DVD com ISO são omitidas da nova VM; o OVA/OVF e os discos VMDK originais não são alterados.</small>
      {!!source.networks.length && <fieldset><legend>Mapeamento de redes</legend>{source.networks.map(n => <label key={n}>{n}<select value={mapping[n] ?? ''} onChange={e => setMapping(m => ({ ...m, [n]:e.target.value }))} disabled={locked}><option value="">Selecionar rede de destino</option>{networks.map(net => <option key={net.id} value={net.id}>{net.name}</option>)}</select></label>)}</fieldset>}
      {source.format === 'ova' && !local && <p className="warn">O OVA remoto será preparado temporariamente no computador. É necessário espaço local para o arquivo completo.</p>}</>}
    <footer><button onClick={onCancel}>Cancelar</button><button className="primary" disabled={!ready || locked} onClick={deploy}>{local ? 'Importar' : 'Implantar'}</button></footer>
  </section></div>;
}
