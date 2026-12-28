import { randomUUID } from 'node:crypto';
import {
  AuthenticationError, IvmError, NotFoundError, PermissionError, ProviderUnavailableError, TimeoutError, TlsTrustError, ValidationError,
  type Connection, type ConnectionStatus, type Metric, type Provider, type DatastoreProgress,
} from '@ivm/core';
import { EsxiTasks } from './esxi-tasks';
import { EsxiProvider } from '@ivm/provider-esxi';
import { SimulatedProvider } from '@ivm/provider-mock';
import { AuditRepository, ConnectionRepository, type Db } from '@ivm/database';
import { normalizeFingerprint, probeCertificate, validateDestination, type CertificateInfo, type Logger, type SecretVault } from '@ivm/security';
import type {
  CertificateProbeDTO, ConnectionDTO, ConnectionInventoryDTO, ConnectionTestResultDTO, DashboardDTO, InventoryDTO,
  OperationResultDTO, SnapshotDTO, VmDetailsDTO, VmDeviceOptionsDTO, VmEditOptionsDTO,
} from '@ivm/shared';
import {
  parseCreate, parseCreateSnapshot, parseEditVm, parseId, parsePower, parseSnapshotAction, parseTrust, parseUpdate, parseVmRef,
} from './validation';

export interface ServiceDeps {
  db: Db;
  vault: SecretVault;
  logger: Logger;
  /** Cria o provedor da conexão. Padrão: ESXi real; demais plataformas simuladas (ainda sem adaptador). */
  providerFactory?: (c: Connection, secret: string | null) => Provider;
  /** Lê o certificado do host (somente leitura, sem enviar dados). */
  probe?: (host: string, port: number) => Promise<CertificateInfo>;
  now?: () => Date;
  newId?: () => string;
  actor?: string;
  esxiTaskHistoryFile?: string;
}

const RECONNECT_ON = (e: unknown) =>
  e instanceof TlsTrustError || e instanceof AuthenticationError || e instanceof ProviderUnavailableError || e instanceof TimeoutError;

export interface ConsoleTicket { ticket: string; host: string; port: number; pin: string; viewOnly: boolean; title: string }

export function statusFromError(e: unknown): ConnectionStatus {
  if (e instanceof TlsTrustError) return 'certificate_pending';
  if (e instanceof PermissionError) return 'permission_denied';
  return 'error';
}

export class IvmService {
  private readonly connections: ConnectionRepository;
  private readonly audit: AuditRepository;
  private readonly vault: SecretVault;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly actor: string;
  private readonly providerFactory: (c: Connection, secret: string | null) => Provider;
  private readonly probe: (host: string, port: number) => Promise<CertificateInfo>;
  private readonly runtimeStatus = new Map<string, ConnectionStatus>();
  private readonly pool = new Map<string, Provider>();
  private readonly guestClipboardBusy = new Set<string>();
  private readonly deploymentSessions = new Set<Provider>();
  private readonly esxiTasks:EsxiTasks;
  private readonly taskReconciliation=new Set<string>();
  private readonly vmNames=new Map<string,string>();

  constructor(deps: ServiceDeps) {
    this.connections = new ConnectionRepository(deps.db);
    this.now = deps.now ?? (() => new Date());
    this.esxiTasks=new EsxiTasks(this.now,deps.esxiTaskHistoryFile);
    this.audit = new AuditRepository(deps.db, this.now);
    this.vault = deps.vault;
    this.logger = deps.logger;
    this.newId = deps.newId ?? randomUUID;
    this.actor = deps.actor ?? 'local-admin';
    this.probe = deps.probe ?? probeCertificate;
    this.providerFactory = deps.providerFactory ?? ((c, secret) =>
      c.platform === 'esxi' ? new EsxiProvider({ connection: c, secret: secret ?? '', logger: this.logger }) : new SimulatedProvider(c, this.now));
  }

  // ---------- infraestrutura ----------
  private toDto(c: Connection): ConnectionDTO {
    return {
      id: c.id, name: c.name, platform: c.platform, host: c.host, port: c.port, username: c.username,
      readOnly: c.readOnly, enabled: c.enabled, tlsStatus: c.tlsFingerprintSha256 ? 'trusted' : 'pending',
      hasSecret: c.secretRef !== null,
      status: c.enabled ? (this.runtimeStatus.get(c.id) ?? 'disconnected') : 'disconnected',
      createdAt: c.createdAt, updatedAt: c.updatedAt,
    };
  }
  private require(id: string): Connection {
    const c = this.connections.get(id);
    if (!c) throw new NotFoundError('Conexão não encontrada.');
    return c;
  }
  private record(action: string, result: 'success' | 'failure', correlationId: string, c?: Connection, details?: Record<string, unknown>) {
    this.audit.append({
      action, actor: this.actor, result, correlationId, connectionId: c?.id ?? null,
      resource: c ? `${c.platform}:${c.host}:${c.port}` : null, ...(details ? { details } : {}),
    });
  }
  private async evict(id: string): Promise<void> {
    const p = this.pool.get(id);
    this.pool.delete(id);
    if (p) await p.disconnect().catch(() => undefined);
  }
  private async provider(conn: Connection): Promise<Provider> {
    const cached = this.pool.get(conn.id);
    if (cached) return cached;
    const secret = conn.secretRef ? await this.vault.get(conn.secretRef) : null;
    const p = this.providerFactory(conn, secret);
    await p.connect();
    this.pool.set(conn.id, p);
    return p;
  }
  /** Executa com o provedor da conexão; falhas de rede/credencial/TLS descartam a sessão para reconectar na próxima. */
  private async withProvider<T>(conn: Connection, fn: (p: Provider) => Promise<T>, preserveSession=false): Promise<T> {
    try {
      return await fn(await this.provider(conn));
    } catch (err) {
      if (RECONNECT_ON(err)&&!preserveSession) await this.evict(conn.id);
      throw err;
    }
  }
  /** Imports own a short-lived native SOAP session. Background inventory,
   * TaskManager and telemetry use the regular pool; their reconnect/logout
   * must never invalidate an active session-scoped HttpNfcLease. */
  private async withDeploymentSession<T>(conn:Connection,fn:(provider:Provider)=>Promise<T>):Promise<T>{
    const secret=conn.secretRef?await this.vault.get(conn.secretRef):null;
    const provider=this.providerFactory(conn,secret);
    this.deploymentSessions.add(provider);
    try{await provider.connect();return await fn(provider);}
    finally{this.deploymentSessions.delete(provider);await provider.disconnect().catch(()=>undefined);}
  }
  async dispose(): Promise<void> {
    await Promise.all([...this.pool.keys()].map((id) => this.evict(id)));
    await Promise.all([...this.deploymentSessions].map(p=>p.disconnect().catch(()=>undefined)));
  }

  // ---------- conexões ----------
  listConnections(): ConnectionDTO[] { return this.connections.list().map((c) => this.toDto(c)); }

  async createConnection(input: unknown): Promise<ConnectionDTO> {
    const correlationId = this.newId();
    const req = parseCreate(input);
    const id = this.newId();
    const ts = this.now().toISOString();
    const secretRef = req.secret !== undefined ? `conn-${id}` : null;
    const conn: Connection = {
      id, name: req.name, platform: req.platform, host: req.host, port: req.port, readOnly: req.readOnly, enabled: true,
      tlsFingerprintSha256: null, secretRef, username: req.username ?? null, createdAt: ts, updatedAt: ts,
    };
    try {
      if (secretRef && req.secret !== undefined) await this.vault.set(secretRef, req.secret);
      this.connections.insert(conn);
    } catch (err) {
      if (secretRef) await this.vault.delete(secretRef).catch(() => undefined);
      this.record('connection.create', 'failure', correlationId, undefined, { name: req.name, platform: req.platform });
      if (err instanceof IvmError) throw err;
      if (err instanceof Error && /UNIQUE/i.test(err.message)) {
        throw new ValidationError('Já existe uma conexão para esta plataforma, host e porta.', { cause: err });
      }
      throw err;
    }
    this.record('connection.create', 'success', correlationId, conn, { name: conn.name, readOnly: conn.readOnly, hasSecret: secretRef !== null });
    this.logger.info('conexão criada', { correlationId, connectionId: id, platform: conn.platform });
    return this.toDto(conn);
  }

  async updateConnection(input: unknown): Promise<ConnectionDTO> {
    const correlationId = this.newId();
    const req = parseUpdate(input);
    const current = this.require(req.id);
    const next: Connection = { ...current, updatedAt: this.now().toISOString() };
    if (req.name !== undefined) next.name = req.name;
    if (req.username !== undefined) next.username = req.username;
    if (req.readOnly !== undefined) next.readOnly = req.readOnly;
    if (req.enabled !== undefined) next.enabled = req.enabled;
    if (req.host !== undefined || req.port !== undefined) {
      const dest = validateDestination(req.host ?? current.host, req.port ?? current.port);
      if (dest.host !== current.host || dest.port !== current.port) {
        next.host = dest.host; next.port = dest.port;
        next.tlsFingerprintSha256 = null; // novo destino => certificado deve ser reconfirmado
      }
    }
    if (req.secret !== undefined) {
      next.secretRef = current.secretRef ?? `conn-${current.id}`;
      await this.vault.set(next.secretRef, req.secret);
    }
    this.connections.update(next);
    await this.evict(current.id);
    this.runtimeStatus.delete(current.id);
    this.record('connection.update', 'success', correlationId, next, { fields: Object.keys(req).filter((k) => k !== 'id') });
    return this.toDto(next);
  }

  async deleteConnection(input: unknown): Promise<null> {
    const correlationId = this.newId();
    const conn = this.require(parseId(input));
    await this.evict(conn.id);
    this.connections.delete(conn.id);
    if (conn.secretRef) await this.vault.delete(conn.secretRef);
    this.runtimeStatus.delete(conn.id);
    this.record('connection.delete', 'success', correlationId, conn, { name: conn.name });
    this.logger.info('conexão removida', { correlationId, connectionId: conn.id });
    return null;
  }

  async testConnection(input: unknown): Promise<ConnectionTestResultDTO> {
    const correlationId = this.newId();
    const conn = this.require(parseId(input));
    this.runtimeStatus.set(conn.id, 'connecting');
    await this.evict(conn.id); // teste = login novo
    try {
      const { res, version } = await this.withProvider(conn, async (p) => ({ res: await p.testConnectivity(), version: await p.getVersionInfo() }));
      const status: ConnectionStatus = !res.ok ? 'error' : version.tested ? 'connected' : 'version_untested';
      this.runtimeStatus.set(conn.id, status);
      this.record('connection.test', res.ok ? 'success' : 'failure', correlationId, conn, { simulated: res.simulated, api: version.apiVersion });
      return { connectionId: conn.id, ok: res.ok, latencyMs: res.latencyMs, message: res.message, status, simulated: res.simulated };
    } catch (err) {
      this.runtimeStatus.set(conn.id, statusFromError(err));
      this.record('connection.test', 'failure', correlationId, conn, { code: err instanceof IvmError ? err.code : 'INTERNAL' });
      this.logger.warn('falha no teste de conexão', { correlationId, connectionId: conn.id, err });
      throw err;
    }
  }

  // ---------- certificado (confirmação por conexão) ----------
  async probeCertificate(input: unknown): Promise<CertificateProbeDTO> {
    const correlationId = this.newId();
    const conn = this.require(parseId(input));
    const info = await this.probe(conn.host, conn.port);
    const previous = conn.tlsFingerprintSha256;
    const trust = previous === null ? 'pending' : normalizeFingerprint(previous) === info.fingerprintSha256 ? 'trusted' : 'changed';
    this.record('tls.probe', 'success', correlationId, conn, { fingerprintSha256: info.fingerprintSha256, trust });
    return { connectionId: conn.id, ...info, trust, previousFingerprintSha256: previous };
  }

  async trustCertificate(input: unknown): Promise<ConnectionDTO> {
    const correlationId = this.newId();
    const req = parseTrust(input);
    const conn = this.require(req.id);
    const fresh = await this.probe(conn.host, conn.port); // relê: o usuário confirma o que o host apresenta AGORA
    if (normalizeFingerprint(req.fingerprintSha256) !== fresh.fingerprintSha256) {
      this.record('tls.trust', 'failure', correlationId, conn, { reason: 'mismatch' });
      throw new TlsTrustError('O certificado apresentado pelo host mudou entre a exibição e a confirmação. Verifique novamente.');
    }
    const next: Connection = { ...conn, tlsFingerprintSha256: fresh.fingerprintSha256, updatedAt: this.now().toISOString() };
    this.connections.update(next);
    await this.evict(conn.id);
    this.runtimeStatus.delete(conn.id);
    this.record('tls.trust', 'success', correlationId, next, { fingerprintSha256: fresh.fingerprintSha256, previous: conn.tlsFingerprintSha256 });
    return this.toDto(next);
  }

  // ---------- inventário e painel ----------
  /** Falha de uma conexão não derruba as demais: o erro vira dado no nó correspondente. */
  async getInventory(): Promise<InventoryDTO> {
    const out: ConnectionInventoryDTO[] = [];
    for (const conn of this.connections.list()) {
      if (!conn.enabled) { out.push({ connection: this.toDto(conn), simulated: false, hosts: [], capabilities: null, error: null }); continue; }
      try {
        const r = await this.withProvider(conn, async (p) => ({
          simulated: p.simulated === true,
          hosts: await p.listHosts(), vms: await p.listVirtualMachines(), capabilities: await p.getCapabilities(),
        }));
        for(const vm of r.vms)this.vmNames.set(vm.id,vm.name);
        if (!this.runtimeStatus.has(conn.id) || this.runtimeStatus.get(conn.id) === 'error' || this.runtimeStatus.get(conn.id) === 'certificate_pending') {
          this.runtimeStatus.set(conn.id, 'connected');
        }
        out.push({
          connection: this.toDto(conn), simulated: r.simulated, capabilities: r.capabilities, error: null,
          hosts: r.hosts.map((h) => ({
            id: h.id, name: h.name,
            vms: r.vms.filter((v) => v.hostId === h.id).map((v) => ({ id: v.id, name: v.name, kind: v.kind, powerState: v.powerState, ipAddress: v.ipAddress, provisionedBytes: v.provisionedBytes ?? null, usedBytes: v.usedBytes ?? null, memoryMiB: v.memoryMiB ?? null, dnsName: v.dnsName ?? null })),
          })),
        });
      } catch (err) {
        this.runtimeStatus.set(conn.id, statusFromError(err));
        this.logger.warn('falha ao obter inventário', { connectionId: conn.id, err });
        out.push({
          connection: this.toDto(conn), simulated: false, hosts: [], capabilities: null,
          error: err instanceof IvmError ? err.message : 'Falha ao obter inventário.',
        });
      }
    }
    return { simulated: out.some((c) => c.simulated), generatedAt: this.now().toISOString(), connections: out };
  }

  async getDashboard(): Promise<DashboardDTO> {
    const inv = await this.getInventory();
    const vmCounts = { on: 0, off: 0, suspended: 0, unknown: 0, total: 0 };
    for (const c of inv.connections) for (const h of c.hosts) for (const vm of h.vms) { vmCounts[vm.powerState] += 1; vmCounts.total += 1; }
    // Soma por métrica entre conexões; métrica ausente permanece ausente (nada é estimado).
    const byName = new Map<Metric['name'], Metric>();
    for (const c of inv.connections) {
      if (c.error || !c.connection.enabled) continue;
      const conn = this.connections.get(c.connection.id);
      if (!conn) continue;
      try {
        for (const m of await this.withProvider(conn, (p) => p.getMetrics())) {
          const acc = byName.get(m.name);
          byName.set(m.name, acc ? { ...acc, used: acc.used + m.used, total: acc.total + m.total, estimated: acc.estimated || m.estimated } : m);
        }
      } catch { /* métrica ausente permanece ausente */ }
    }
    return {
      simulated: inv.simulated, generatedAt: inv.generatedAt, vmCounts, metrics: [...byName.values()],
      connections: inv.connections.map((c) => ({ id: c.connection.id, name: c.connection.name, platform: c.connection.platform, status: c.connection.status })),
    };
  }

  // ---------- arquivos e implantação ESXi ----------
  private readonly datastoreOperations = new Set<string>();
  async esxiDatastore<T>(input:unknown,action:string,write:boolean,exclusive:boolean,fn:(provider:EsxiProvider,report:(p:DatastoreProgress)=>void)=>Promise<T>,options?:{target?:string;signal?:AbortSignal}):Promise<T>{
    const conn=this.require(parseId(input));
    if(!conn.enabled||conn.platform!=='esxi')throw new ValidationError('Selecione uma conexão ESXi ativa.');
    if(!conn.tlsFingerprintSha256)throw new TlsTrustError('Confirme o certificado do servidor ESXi antes de acessar arquivos.');
    if(write&&conn.readOnly)throw new PermissionError('Conexão em modo somente leitura.');
    if(exclusive&&this.datastoreOperations.has(conn.id))throw new ValidationError('Há uma transferência ou implantação em andamento neste servidor.');
    if(exclusive)this.datastoreOperations.add(conn.id);
    const correlationId=this.newId();
    const job=exclusive||write?this.esxiTasks.start(conn.id,'datastore.'+action,options?.target??conn.name):undefined;
    try{
      const run=(provider:Provider)=>{
        if(!(provider instanceof EsxiProvider))throw new ValidationError('O explorador exige o provedor ESXi real.');
        return fn(provider,p=>{if(job)this.esxiTasks.progress(job,p);});
      };
      const result=action==='deploy'?await this.withDeploymentSession(conn,run):
        await this.withProvider(conn,run,action==='serverTasks'||!exclusive&&this.datastoreOperations.has(conn.id));
      const cancelled=!!(result&&typeof result==='object'&&'cancelled' in result&&result.cancelled===true);
      if(job)this.esxiTasks.update(job,cancelled?'cancelled':'succeeded');
      if(exclusive||write)this.record('datastore.'+action,'success',correlationId,conn);
      return result;
    }catch(e){
      if(job)this.esxiTasks.update(job,options?.signal?.aborted&&e===options.signal.reason?'cancelled':(e instanceof TimeoutError||e instanceof ProviderUnavailableError&&!/^O ESXi (recusou|respondeu com erro)|^ESXi (não iniciou|recusou)/.test(e.message))?'unknown':'failed',e instanceof IvmError?e.message:undefined);
      if(exclusive||write)this.record('datastore.'+action,'failure',correlationId,conn,{code:e instanceof IvmError?e.code:'INTERNAL'});
      throw e;
    }finally{if(exclusive)this.datastoreOperations.delete(conn.id);}
  }

  async listEsxiTasks(input:unknown){
    const conn=this.require(parseId(input));
    if(conn.platform!=='esxi')throw new ValidationError('Selecione uma conexão ESXi.');
    if(conn.enabled&&conn.tlsFingerprintSha256&&!this.taskReconciliation.has(conn.id)){
      this.taskReconciliation.add(conn.id);
      try{
        for(const job of this.esxiTasks.pending(conn.id)){
          try{
            const task=await this.withProvider(conn,p=>p.getTask(job.remoteId!),this.datastoreOperations.has(conn.id));
            if(task.state==='succeeded'||task.state==='failed'||task.state==='cancelled')this.esxiTasks.update(job,task.state,task.message);
          }catch(e){if(e instanceof NotFoundError)this.esxiTasks.update(job,'unknown','A tarefa não está mais disponível no ESXi. Resultado não confirmado.');}
        }
      }finally{this.taskReconciliation.delete(conn.id);}
    }
    return this.esxiTasks.list(conn.id);
  }

  // ---------- operações em VM ----------
  private vmTarget(connectionId: string, vmId: string): Connection {
    const conn = this.require(connectionId);
    if (!conn.enabled) throw new ValidationError('A conexão está desativada.');
    if (!vmId.startsWith(`${conn.id}:`)) throw new ValidationError('A máquina virtual não pertence a esta conexão.');
    return conn;
  }
  private needConfirm(confirmed: boolean) {
    if (!confirmed) throw new ValidationError('Esta operação exige confirmação explícita do usuário.');
  }
  private async operate(action: string, conn: Connection, vmId: string, details: Record<string, unknown>, fn: (p: Provider) => Promise<{ state: OperationResultDTO['state']; message?: string; id?:string }>): Promise<OperationResultDTO> {
    const correlationId = this.newId();
    const job=conn.platform==='esxi'?this.esxiTasks.start(conn.id,action+(typeof details.action==='string'?':'+details.action:''),this.vmNames.get(vmId)??vmId):undefined;
    try {
      const t = await this.withProvider(conn, fn);
      if(job)this.esxiTasks.update(job,t.state,t.message,t.id);
      const failed = t.state === 'failed';
      this.record(action, failed ? 'failure' : 'success', correlationId, conn, { vmId, state: t.state, ...details });
      if (failed) throw new ProviderUnavailableError(`O ESXi informou falha na operação: ${t.message ?? 'sem detalhes'}`);
      return { state: t.state, message: t.message ?? (t.state === 'succeeded' ? 'Operação concluída.' : 'Operação em andamento no ESXi.') };
    } catch (err) {
      if(job)this.esxiTasks.update(job,RECONNECT_ON(err)?'unknown':'failed',err instanceof IvmError?err.message:undefined);
      if (!(err instanceof ProviderUnavailableError && /informou falha/.test(err.message))) {
        this.record(action, 'failure', correlationId, conn, { vmId, code: err instanceof IvmError ? err.code : 'INTERNAL', ...details });
      }
      throw err;
    }
  }

  async powerAction(input: unknown): Promise<OperationResultDTO> {
    const req = parsePower(input);
    const conn = this.vmTarget(req.connectionId, req.vmId);
    if (conn.readOnly) throw new PermissionError('A conexão está em modo somente leitura. Desative esse modo para executar operações.');
    if (req.action !== 'power_on') this.needConfirm(req.confirmed);
    return this.operate('vm.power', conn, req.vmId, { action: req.action }, (p) => p.executePowerAction(req.vmId, req.action));
  }

  async removeVm(input: unknown): Promise<OperationResultDTO> {
    const {connectionId,vmId,o}=parseVmRef(input);
    const mode=o['mode'];
    if(mode!=='unregister'&&mode!=='destroy')throw new ValidationError('Modo de remoção inválido.');
    this.needConfirm(o['confirmed']===true);
    if(mode==='destroy'&&o['acknowledgeDiskDeletion']!==true)throw new ValidationError('Confirme a exclusão permanente dos arquivos.');
    const conn=this.vmTarget(connectionId,vmId);
    if(conn.readOnly)throw new PermissionError('A conexão está em modo somente leitura.');
    if(conn.platform!=='esxi')throw new ValidationError('Operação disponível apenas no ESXi.');
    return this.operate('vm.remove',conn,vmId,{action:mode},p=>{
      if(!(p instanceof EsxiProvider))throw new ValidationError('A remoção exige uma conexão ESXi real.');
      return p.removeVirtualMachine(vmId,mode);
    });
  }

  async getVmDetails(input: unknown): Promise<VmDetailsDTO> {
    const { connectionId, vmId } = parseVmRef(input);
    const conn = this.vmTarget(connectionId, vmId);
    return this.withProvider(conn, (p) => p.getVirtualMachineDetails(vmId));
  }

  /** USO INTERNO do processo principal: o ticket (credencial temporária) jamais é enviado ao renderer nem gravado. */
  async acquireConsole(input: unknown): Promise<ConsoleTicket> {
    const correlationId = this.newId();
    const { connectionId, vmId } = parseVmRef(input);
    const conn = this.vmTarget(connectionId, vmId);
    if (!conn.tlsFingerprintSha256) throw new TlsTrustError('Certificado ainda não confirmado. Confirme o certificado antes de abrir o console.');
    try {
      const d = await this.withProvider(conn, (p) => p.openConsole(vmId));
      if (d.kind !== 'embedded-webmks') throw new ValidationError(d.kind === 'unsupported' ? d.reason : 'Este tipo de console ainda não é suportado.');
      this.record('console.open', 'success', correlationId, conn, { vmId });
      return { ticket: d.ticket, host: d.host, port: d.port, pin: conn.tlsFingerprintSha256, viewOnly: conn.readOnly, title: conn.name };
    } catch (err) {
      this.record('console.open', 'failure', correlationId, conn, { vmId, code: err instanceof IvmError ? err.code : 'INTERNAL' });
      throw err;
    }
  }

  /** Credenciais de convidado ficam somente na sessão de console no processo principal. */
  async guestClipboard(ref:{connectionId:string;vmId:string},credentials:{username:string;password:string},action:'probe'|'read'|'write',contents?:string,signal?:AbortSignal):Promise<string>{
    const {connectionId,vmId}=parseVmRef(ref);
    const conn=this.vmTarget(connectionId,vmId);
    if(conn.platform!=='esxi'||conn.readOnly||!conn.tlsFingerprintSha256)throw new PermissionError('Clipboard do convidado exige uma conexão ESXi confiável e não somente leitura.');
    const key=JSON.stringify([connectionId,vmId]);
    if(this.guestClipboardBusy.has(key))throw new ValidationError('Outra operação de clipboard está em andamento nesta VM.');
    this.guestClipboardBusy.add(key);
    try{
      return await this.withProvider(conn,async p=>{
        if(!(p instanceof EsxiProvider))throw new ValidationError('Guest Operations exige um ESXi real.');
        return p.guestClipboard(vmId,credentials,action,contents,signal);
      });
    }finally{this.guestClipboardBusy.delete(key);}
  }

  async getVmEditOptions(input: unknown): Promise<VmEditOptionsDTO> {
    const { connectionId, vmId } = parseVmRef(input);
    const conn = this.vmTarget(connectionId, vmId);
    return this.withProvider(conn, (p) => p.getVmEditOptions(vmId));
  }

  async getVmDeviceOptions(input: unknown): Promise<VmDeviceOptionsDTO> {
    const { connectionId, vmId } = parseVmRef(input);
    const conn = this.vmTarget(connectionId, vmId);
    return this.withProvider(conn, (p) => p.getVmDeviceOptions(vmId));
  }

  async editVm(input: unknown): Promise<OperationResultDTO> {
    const req = parseEditVm(input);
    const conn = this.vmTarget(req.connectionId, req.vmId);
    if (conn.readOnly) throw new PermissionError('A conexão está em modo somente leitura. Desative esse modo para editar a VM.');
    this.needConfirm(req.confirmed);
    return this.operate('vm.edit', conn, req.vmId, { fields: Object.keys(req.change), ...(req.change.deviceChanges ? { deviceOps: req.change.deviceChanges.map((d) => d.op) } : {}) }, (p) => p.reconfigureVirtualMachine(req.vmId, req.change));
  }

  async listSnapshots(input: unknown): Promise<SnapshotDTO[]> {
    const { connectionId, vmId } = parseVmRef(input);
    const conn = this.vmTarget(connectionId, vmId);
    const list = await this.withProvider(conn, (p) => p.listSnapshots(vmId));
    return list.map((s) => ({ id: s.id, name: s.name, description: s.description, createdAt: s.createdAt, parentId: s.parentId }));
  }
  async createSnapshot(input: unknown): Promise<OperationResultDTO> {
    const req = parseCreateSnapshot(input);
    const conn = this.vmTarget(req.connectionId, req.vmId);
    if (conn.readOnly) throw new PermissionError('A conexão está em modo somente leitura.');
    return this.operate('snapshot.create', conn, req.vmId, { name: req.name }, (p) => p.createSnapshot(req.vmId, req.name, req.description));
  }
  async revertSnapshot(input: unknown): Promise<OperationResultDTO> {
    const req = parseSnapshotAction(input);
    const conn = this.vmTarget(req.connectionId, req.vmId);
    if (conn.readOnly) throw new PermissionError('A conexão está em modo somente leitura.');
    this.needConfirm(req.confirmed);
    return this.operate('snapshot.revert', conn, req.vmId, { snapshotId: req.snapshotId }, (p) => p.revertSnapshot(req.vmId, req.snapshotId));
  }
  async deleteSnapshot(input: unknown): Promise<OperationResultDTO> {
    const req = parseSnapshotAction(input);
    const conn = this.vmTarget(req.connectionId, req.vmId);
    if (conn.readOnly) throw new PermissionError('A conexão está em modo somente leitura.');
    this.needConfirm(req.confirmed);
    return this.operate('snapshot.delete', conn, req.vmId, { snapshotId: req.snapshotId }, (p) => p.deleteSnapshot(req.vmId, req.snapshotId));
  }

  listAudit(limit = 100) { return this.audit.list(limit); }
}
