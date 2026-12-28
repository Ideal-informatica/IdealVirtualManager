import { randomUUID, X509Certificate } from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import selfsigned from 'selfsigned';
import { WebSocketServer, type WebSocket as Ws } from 'ws';
import { sha256Fingerprint } from '@ivm/security';

/** Servidor ESXi FALSO para testes: fala o protocolo VIM/SOAP em /sdk com TLS autoassinado. Nunca usar em produção. */
interface Snap { id: string; name: string; description: string; parent: string | null; createdAt: string }
interface FakeVm { id: string; name: string; power: 'poweredOn' | 'poweredOff' | 'suspended'; ip: string | null; template: boolean; snaps: Snap[]; devices: string[]; numCpu: number; memoryMB: number; annotation: string; extra: Record<string, string>; guestId: string; coresPerSocket: number; cpuHotAdd: boolean; memHotAdd: boolean; cpuAlloc: Alloc; memAlloc: Alloc }
export interface FakeConsole {
  connections: number; clientCutTexts: string[]; keys: Array<{ down: boolean; key: number }>; pointers: Array<{ mask: number; x: number; y: number }>;
  tickets: Set<string>; versionsSeen: string[]; sendCutText(text: string): void; requireProtocol: boolean;
}
interface Alloc { reservation: number; limit: number; level: string; shares: number }

export interface FakeEsxi {
  host: string; port: number; fingerprint: string; user: string; password: string;
  vms: Map<string, FakeVm>;
  datastoreFiles: Map<string, Buffer>; datastoreFolders: Set<string>; nfcUploaded: Buffer[]; nfcLeaseIds: string[];
  stats: { requests: number; methods: string[]; mutations: string[]; logins: number; fileOps: string[]; folderRequests: number; soapSessions: {method:string;type:string;session:string}[]; nfcUploadSessions:string[]; ovfDescriptors:string[] };
  defaultDevices(name: string, id: string): string[];
  console: FakeConsole;
  expireSessions(): void;
  failTasks: boolean;
  omitDatastoreUncommitted: boolean;
  hangRequests: boolean;
  folderProbeUnsupported: boolean;
  rejectUnfilteredRootSearch: boolean;
  rejectDatastoreSearch: boolean;
  omitDatastoreBrowser: boolean;
  nativeImportSpecFault: boolean;
  nativeImportLeaseFault: boolean;
  nfcSize: number;
  nfcInitializationSteps: (number|null)[];
  omitNfcState: boolean;
  close(): Promise<void>;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const wrap = (body: string) =>
  '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenc="http://schemas.xmlsoap.org/soap/encoding/" xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body>' + body + '</soapenv:Body></soapenv:Envelope>';
const fault = (str: string, kind: string) =>
  wrap(`<soapenv:Fault><faultcode>ServerFaultCode</faultcode><faultstring>${esc(str)}</faultstring><detail><${kind}Fault xmlns="urn:vim25" xsi:type="${kind}"></${kind}Fault></detail></soapenv:Fault>`);
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const sval = (t: string, v: string | number | boolean) => `<val xsi:type="xsd:${t}">${esc(String(v))}</val>`;

export async function startFakeEsxi(opts: { user?: string; password?: string; apiVersion?: string } = {}): Promise<FakeEsxi> {
  const user = opts.user ?? 'root';
  const password = opts.password ?? 'S3nh@-Lab-ESXi';
  const apiVersion = opts.apiVersion ?? '6.5';
  const pems = await Promise.resolve(selfsigned.generate([{ name: 'commonName', value: 'esxi-lab.local' }], { keySize: 2048 } as never));
  const cert = (pems as { cert: string }).cert;
  const key = (pems as { private: string }).private;

  const dev = (type: string, key: number, label: string, summary: string, inner = '') => `<VirtualDevice xsi:type="${type}"><key>${key}</key><deviceInfo><label>${label}</label><summary>${summary}</summary></deviceInfo>${inner}</VirtualDevice>`;
  const conn = (s: boolean, c: boolean) => `<connectable><startConnected>${s}</startConnected><allowGuestControl>true</allowGuestControl><connected>${c}</connected></connectable>`;
  const defaultDevices = (name: string, id: string): string[] => [
    dev('VirtualPCIController', 100, 'PCI controller 0', 'PCI controller 0', '<busNumber>0</busNumber>'),
    dev('VirtualIDEController', 200, 'IDE 0', 'IDE 0', '<busNumber>0</busNumber><device>3002</device>'),
    dev('VirtualSIOController', 400, 'SIO controller 0', 'Super IO controller 0', '<busNumber>0</busNumber><device>8000</device>'),
    dev('VirtualMachineVideoCard', 500, 'Video card', 'Video card', '<videoRamSizeInKB>4096</videoRamSizeInKB><numDisplays>1</numDisplays>'),
    dev('VirtualLsiLogicController', 1000, 'SCSI controller 0', 'LSI Logic Parallel', '<busNumber>0</busNumber><device>2000</device><sharedBus>noSharing</sharedBus>'),
    dev('VirtualCdrom', 3002, 'CD/DVD drive 1', 'Client Device', `<backing xsi:type="VirtualCdromRemotePassthroughBackingInfo"><deviceName></deviceName><exclusive>false</exclusive></backing>${conn(false, false)}<controllerKey>200</controllerKey><unitNumber>0</unitNumber>`),
    dev('VirtualDisk', 2000, 'Hard disk 1', '41,943,040 KB', `<backing xsi:type="VirtualDiskFlatVer2BackingInfo"><fileName>[datastore1] ${esc(name)}/${esc(name)}.vmdk</fileName><diskMode>persistent</diskMode><thinProvisioned>true</thinProvisioned></backing><controllerKey>1000</controllerKey><unitNumber>0</unitNumber><capacityInKB>41943040</capacityInKB><capacityInBytes>42949672960</capacityInBytes>`),
    dev('VirtualFloppy', 8000, 'Floppy drive 1', 'Client Device', `<backing xsi:type="VirtualFloppyRemoteDeviceBackingInfo"><deviceName></deviceName></backing>${conn(false, false)}<controllerKey>400</controllerKey><unitNumber>0</unitNumber>`),
    dev('VirtualVmxnet3', 4000, 'Network adapter 1', 'VM Network', `<backing xsi:type="VirtualEthernetCardNetworkBackingInfo"><deviceName>VM Network</deviceName><network type="Network">network-1</network></backing>${conn(true, true)}<controllerKey>100</controllerKey><unitNumber>7</unitNumber><addressType>assigned</addressType><macAddress>00:0c:29:aa:bb:0${id}</macAddress>`),
  ];
  const base = () => ({ extra: {} as Record<string, string>, devices: [] as string[], guestId: 'windows2019srv_64Guest', coresPerSocket: 1, cpuHotAdd: false, memHotAdd: false,
    cpuAlloc: { reservation: 0, limit: -1, level: 'normal', shares: 2000 }, memAlloc: { reservation: 0, limit: -1, level: 'normal', shares: 40960 } });
  const vms = new Map<string, FakeVm>([
    ['1', { id: '1', name: 'lab-dc01', power: 'poweredOn', ip: '192.0.2.11', template: false, snaps: [], numCpu: 2, memoryMB: 4096, annotation: 'Controlador de domínio', ...base() }],
    ['2', { id: '2', name: 'lab-arquivos', power: 'poweredOn', ip: '192.0.2.12', template: false, snaps: [], numCpu: 4, memoryMB: 8192, annotation: '', ...base() }],
    ['3', { id: '3', name: 'lab-teste', power: 'poweredOff', ip: null, template: false, snaps: [], numCpu: 1, memoryMB: 2048, annotation: '', ...base() }],
    ['4', { id: '4', name: 'modelo-base', power: 'poweredOff', ip: null, template: true, snaps: [], numCpu: 1, memoryMB: 1024, annotation: '', ...base() }],
  ]);
  for (const v of vms.values()) v.devices = defaultDevices(v.name, v.id);
  const datastoreFiles=new Map<string,Buffer>([['backup/backup.vmx',Buffer.from('config.version = "8"')],['backup/disk.vmdk',Buffer.from('disk')],['install.iso',Buffer.from('ISO')]]);
  const datastoreFolders=new Set(['','backup']);
  const nfcUploaded:Buffer[]=[];const registeredPaths=new Map<string,string>();
  const nfcLeaseIds:string[]=[];let activeLease:string|null=null;let nfcPath='';let importHasIso=false;let leasePoll=0;let leaseState='initializing';let activeLeaseSession='';
  const sessions = new Set<string>();
  const tasks = new Map<string, { polls: number; error: boolean; result?: string; method:string; target:string }>();
  let seq = 0;
  const stats = { requests: 0, methods: [] as string[], mutations: [] as string[], logins: 0, fileOps: [] as string[], folderRequests: 0,soapSessions:[] as {method:string;type:string;session:string}[],nfcUploadSessions:[] as string[],ovfDescriptors:[] as string[] };
  const MUTATING = /^(?!Search).*Task$|^ShutdownGuest$|^RebootGuest$|^UnregisterVM$/;

  const snapTree = (vm: FakeVm, parent: string | null): string =>
    vm.snaps.filter((s) => s.parent === parent).map((s) => {
      const fields = `<snapshot type="VirtualMachineSnapshot">${s.id}</snapshot><vm type="VirtualMachine">${vm.id}</vm><name>${esc(s.name)}</name><description>${esc(s.description)}</description><id>${s.id.replace(/\D/g, '')}</id><createTime>${s.createdAt}</createTime><state>poweredOff</state><quiesced>false</quiesced><backupManifest></backupManifest>`;
      const kids = vm.snaps.filter((c) => c.parent === s.id).map((c) => `<childSnapshotList>${inner(vm, c)}</childSnapshotList>`).join('');
      return parent === null ? `<VirtualMachineSnapshotTree>${fields}${kids}</VirtualMachineSnapshotTree>` : '';
    }).join('');
  const inner = (vm: FakeVm, s: Snap): string => {
    const kids = vm.snaps.filter((c) => c.parent === s.id).map((c) => `<childSnapshotList>${inner(vm, c)}</childSnapshotList>`).join('');
    return `<snapshot type="VirtualMachineSnapshot">${s.id}</snapshot><vm type="VirtualMachine">${vm.id}</vm><name>${esc(s.name)}</name><description>${esc(s.description)}</description><id>${s.id.replace(/\D/g, '')}</id><createTime>${s.createdAt}</createTime><state>poweredOff</state><quiesced>false</quiesced><backupManifest></backupManifest>${kids}`;
  };

  const propsFor = (type: string, id: string, paths: string[]): string => {
    const out: string[] = [];
    const add = (n: string, v: string | null) => { if (paths.includes(n) && v !== null) out.push(`<propSet><name>${n}</name>${v}</propSet>`); };
    if (type === 'VirtualMachine') {
      const vm = vms.get(id); if (!vm) return '';
      add('name', sval('string', vm.name));
      add('runtime.powerState', `<val xsi:type="VirtualMachinePowerState">${vm.power}</val>`);
      add('runtime.host', '<val type="HostSystem" xsi:type="ManagedObjectReference">ha-host</val>');
      add('guest.ipAddress', vm.power === 'poweredOn' && vm.ip ? sval('string', vm.ip) : null);
      add('guest.hostName', vm.power==='poweredOn'?sval('string',vm.name+'.local'):null);
      add('summary.storage.committed',sval('long',2147483648));
      add('summary.storage.uncommitted',vm.id==='3'?null:sval('long',8589934592));
      add('config.template', sval('boolean', vm.template));
      add('guest.guestFullName', sval('string', 'Microsoft Windows Server 2019 (64-bit)'));
      add('config.guestFullName', sval('string', 'Microsoft Windows Server 2019 (64-bit)'));
      add('guest.toolsRunningStatus', sval('string', vm.power === 'poweredOn' ? 'guestToolsRunning' : 'guestToolsNotRunning'));
      add('config.hardware.numCPU', sval('int', vm.numCpu)); add('config.hardware.numCoresPerSocket', sval('int', vm.coresPerSocket));
      add('config.guestId', sval('string', vm.guestId)); add('config.version', sval('string', 'vmx-11'));
      add('environmentBrowser', '<val type="EnvironmentBrowser" xsi:type="ManagedObjectReference">envbrowser-1</val>');
      add('config.extraConfig', `<val xsi:type="ArrayOfOptionValue">${Object.entries(vm.extra).map(([k, v]) => `<OptionValue><key>${k}</key><value xsi:type="xsd:string">${v}</value></OptionValue>`).join('')}</val>`);
      add('config.memoryHotAddEnabled', sval('boolean', vm.memHotAdd)); add('config.cpuHotAddEnabled', sval('boolean', vm.cpuHotAdd));
      for (const [pre, al] of [['config.cpuAllocation', vm.cpuAlloc], ['config.memoryAllocation', vm.memAlloc]] as const) {
        add(`${pre}.reservation`, sval('long', al.reservation)); add(`${pre}.limit`, sval('long', al.limit));
        add(`${pre}.shares.level`, `<val xsi:type="SharesLevel">${al.level}</val>`); add(`${pre}.shares.shares`, sval('int', al.shares));
      }
      add('config.hardware.memoryMB', sval('int', vm.memoryMB));
      add('config.annotation', vm.annotation ? sval('string', vm.annotation) : null);
      add('config.files.vmPathName', sval('string', registeredPaths.get(id)??`[datastore1] ${vm.name}/${vm.name}.vmx`));
      add('datastore','<val xsi:type="ArrayOfManagedObjectReference"><ManagedObjectReference type="Datastore">datastore-1</ManagedObjectReference></val>');
      add('storage.perDatastoreUsage','<val xsi:type="ArrayOfVirtualMachineUsageOnDatastore"><VirtualMachineUsageOnDatastore><datastore type="Datastore">datastore-1</datastore><committed>1024</committed><uncommitted>21474836480</uncommitted></VirtualMachineUsageOnDatastore></val>');
      add('summary.quickStats.overallCpuUsage', vm.power === 'poweredOn' ? sval('int', 250) : null);
      add('summary.quickStats.guestMemoryUsage', vm.power === 'poweredOn' ? sval('int', 1024) : null);
      add('config.hardware.device', `<val xsi:type="ArrayOfVirtualDevice">${vm.devices.join('')}</val>`);
      add('snapshot.rootSnapshotList', vm.snaps.length ? `<val xsi:type="ArrayOfVirtualMachineSnapshotTree">${snapTree(vm, null)}</val>` : null);
    } else if(type==='Datacenter'){
      add('vmFolder','<val type="Folder" xsi:type="ManagedObjectReference">ha-folder-vm</val>');
    } else if(type==='ComputeResource'){
      add('resourcePool','<val type="ResourcePool" xsi:type="ManagedObjectReference">ha-root-pool</val>');
    } else if(type==='HttpNfcLease'){
      if(paths.includes('state')){
        const init=server.nfcInitializationSteps[leasePoll];
        leaseState=importHasIso||server.nativeImportLeaseFault?'error':leasePoll<server.nfcInitializationSteps.length?'initializing':'ready';
        leasePoll++;
        if(!server.omitNfcState)add('state',sval('string',leaseState));
        if(leaseState==='initializing'&&init!=null)add('initializeProgress',sval('int',init));
      }
      // In the real API info is not valid until ready and error only in error state.
      if(server.nativeImportLeaseFault)add('error','<val xsi:type="LocalizedMethodFault"><fault xsi:type="FileAlreadyExists"><file>[datastore1] conflict.vmx</file></fault><localizedMessage>File already exists</localizedMessage></val>');
      if(importHasIso)add('error','<val xsi:type="LocalizedMethodFault"><fault xsi:type="FileNotFound"><file>[old-datastore] missing.iso</file></fault><localizedMessage>A general system error occurred: vim.fault.FileNotFound</localizedMessage></val>');
      if(leaseState==='ready')add('info','<val xsi:type="HttpNfcLeaseInfo"><deviceUrl><key>disk-1</key><importKey>disk-1</importKey><url>https://*:'+server.port+nfcPath+'</url></deviceUrl><leaseTimeout>60</leaseTimeout></val>');
    } else if (type === 'HostSystem') {
      add('parent','<val type="ComputeResource" xsi:type="ManagedObjectReference">ha-compute</val>');
      add('name', sval('string', 'esxi-lab-01.local'));
      add('summary.hardware.vendor',sval('string','Dell Inc.'));
      add('summary.hardware.model',sval('string','PowerEdge Lab'));
      add('summary.hardware.cpuModel',sval('string','Intel Xeon Lab'));
      add('summary.hardware.numCpuPkgs',sval('short',2));add('summary.hardware.numCpuThreads',sval('short',16));
      add('runtime.bootTime',sval('dateTime','2026-01-01T00:00:00Z'));add('runtime.inMaintenanceMode',sval('boolean',false));
      add('runtime.connectionState',sval('string','connected'));
      add('summary.hardware.cpuMhz', sval('int', 2400)); add('summary.hardware.numCpuCores', sval('short', 8));
      add('summary.hardware.memorySize', sval('long', 32 * 1024 ** 3));
      add('summary.quickStats.overallCpuUsage', sval('int', 3600)); add('summary.quickStats.overallMemoryUsage', sval('int', 12288));
    } else if (type === 'Datastore') {
      add('name', sval('string', 'datastore1')); if(!server.omitDatastoreBrowser)add('browser', '<val type="HostDatastoreBrowser" xsi:type="ManagedObjectReference">browser-1</val>'); add('summary.accessible', sval('boolean', true));
      if(!server.omitDatastoreUncommitted)add('summary.uncommitted',sval('long',400*1024**3));
      add('summary.capacity', sval('long', 500 * 1024 ** 3)); add('summary.freeSpace', sval('long', 200 * 1024 ** 3));
    } else if (type === 'Network') {
      add('name', sval('string', id === 'network-2' ? 'externa' : 'VM Network'));
    } else if(type==='TaskManager'){
      add('recentTask','<val xsi:type="ArrayOfManagedObjectReference">'+[...tasks.keys()].map(id=>'<ManagedObjectReference type="Task">'+esc(id)+'</ManagedObjectReference>').join('')+'</val>');
    } else if (type === 'Task') {
      const t = tasks.get(id); if (!t) return '';
      t.polls += 1;
      const state = t.polls < 2 ? 'running' : t.error ? 'error' : 'success';
      add('info.state', `<val xsi:type="TaskInfoState">${state}</val>`);
      add('info.descriptionId', sval('string', 'fake.task')); add('info.result', t.result ?? null);
      add('info.name',sval('string',t.method));add('info.entityName',sval('string',t.target));
      add('info.reason','<val xsi:type="TaskReasonUser"><userName>root</userName></val>');
      add('info.queueTime',sval('dateTime','2026-12-27T08:00:00Z'));add('info.startTime',sval('dateTime','2026-12-27T08:00:01Z'));
      add('info.completeTime',state==='running'?null:sval('dateTime','2026-12-27T08:00:03Z'));
      add('info.progress',sval('int',state==='running'?42:100));
      add('info.error', state === 'error' ? '<val xsi:type="LocalizedMethodFault"><fault xsi:type="GenericVmConfigFault"></fault><localizedMessage>Falha simulada no ESXi</localizedMessage></val>' : null);
    }
    return out.join('');
  };

  const idsOfType = (type: string): string[] =>
    type === 'VirtualMachine' ? [...vms.keys()] : type === 'HostSystem' ? ['ha-host'] : type === 'Datastore' ? ['datastore-1'] : type === 'Network' ? ['network-1', 'network-2'] : type==='Datacenter'?['ha-datacenter']:type==='ComputeResource'?['ha-compute']:[];

  const handle = (method: string, body: string, setCookie: (c: string) => void, sid:string): { status: number; xml: string } => {
    const argId = (re: RegExp) => body.match(re)?.[1] ?? '';
    const thisId = argId(/<_this type="[^"]+">([^<]+)<\/_this>/);
    const task = (error = false, result?: string) => { const number = ++seq; const id = method.startsWith('SearchDatastore') ? `haTask-5f5be28c-3e2dbeab-1234-123456789012-datastorebrowser-vim.host.DatastoreBrowser.search-${number}` : method === 'RegisterVM_Task' ? `haTask-ha-folder-vm-vim.Folder.registerVm-123456789012345678901234567890-${number}` : `task-${number}`; tasks.set(id, { polls: 0, error: error || server.failTasks,method,target:vms.get(thisId)?.name??thisId, ...(result ? { result } : {}) }); return wrap(`<${method}Response xmlns="urn:vim25"><returnval type="Task">${id}</returnval></${method}Response>`); };
    switch (method) {
      case 'RetrieveServiceContent':
        return { status: 200, xml: wrap(`<RetrieveServiceContentResponse xmlns="urn:vim25"><returnval><rootFolder type="Folder">ha-folder-root</rootFolder><propertyCollector type="PropertyCollector">ha-property-collector</propertyCollector><viewManager type="ViewManager">ViewManager</viewManager><about><name>VMware ESXi</name><fullName>VMware ESXi ${apiVersion}.0 build-4564106</fullName><vendor>VMware, Inc.</vendor><version>${apiVersion}.0</version><build>4564106</build><apiType>HostAgent</apiType><apiVersion>${apiVersion}</apiVersion></about><sessionManager type="SessionManager">ha-sessionmgr</sessionManager><taskManager type="TaskManager">ha-taskmgr</taskManager><fileManager type="FileManager">ha-filemanager</fileManager><ovfManager type="OvfManager">ha-ovfmanager</ovfManager></returnval></RetrieveServiceContentResponse>`) };
      case 'SearchDatastore_Task': {
        if(server.rejectDatastoreSearch)return {status:500,xml:fault('Datastore search unavailable','InvalidRequest')};
        // Reproduz a validação SOAP do ESXi 6.5: todos os flags são exigidos em details.
        const details=argId(/<details>([\s\S]*?)<\/details>/);
        for(const flag of ['fileType','fileSize','modification','fileOwner']){
          if(!new RegExp('<'+flag+'>(true|false|0|1)</'+flag+'>').test(details))
            return {status:500,xml:fault('Required property '+flag+' is missing from data object of type FileQueryFlags','InvalidRequest')};
        }
        const path=unesc(argId(/<datastorePath>([^<]*)<\/datastorePath>/)).replace(/^\[datastore1\]\s*/,'').replace(/\/$/,'');
        if(!datastoreFolders.has(path))return {status:500,xml:fault('Folder missing','FileNotFound')};
        const pattern=unesc(argId(/<matchPattern>([^<]*)<\/matchPattern>/));
        if(!path&&!pattern&&server.rejectUnfilteredRootSearch)return {status:500,xml:fault('Full root search disabled for regression test','InvalidRequest')};
        const matches=(name:string)=>!pattern||name.toLowerCase()===pattern.toLowerCase();
        const prefix=path?path+'/':'';
        const folders=[...datastoreFolders].filter(f=>f!==path&&f.startsWith(prefix)&&!f.slice(prefix.length).includes('/')&&matches(f.slice(prefix.length)));
        const files=[...datastoreFiles].filter(([f])=>f.startsWith(prefix)&&!f.slice(prefix.length).includes('/')&&matches(f.slice(prefix.length)));
        return {status:200,xml:task(false,'<val xsi:type="HostDatastoreBrowserSearchResults"><folderPath>'+esc(path)+'</folderPath>'+
          folders.map(f=>'<file xsi:type="FolderFileInfo"><path>'+esc(f.slice(prefix.length))+'</path></file>').join('')+
          files.map(([f,b])=>'<file xsi:type="FileInfo"><path>'+esc(f.slice(prefix.length))+'</path><fileSize>'+b.length+'</fileSize></file>').join('')+'</val>')};
      }
      case 'MakeDirectory':{
        const path=unesc(argId(/<name>([^<]*)<\/name>/)).replace(/^\[datastore1\]\s*/,'');
        if(datastoreFolders.has(path)||datastoreFiles.has(path))return {status:500,xml:fault('Folder exists','AlreadyExists')};
        datastoreFolders.add(path);stats.mutations.push(method);return {status:200,xml:wrap('<MakeDirectoryResponse xmlns="urn:vim25"/>')};
      }
      case 'RegisterVM_Task':{
        const path=unesc(argId(/<path>([^<]*)<\/path>/));
        const name=unesc(argId(/<name>([^<]*)<\/name>/));
        if(!datastoreFiles.has(path.replace(/^\[datastore1\]\s*/,'')))return {status:500,xml:fault('VMX missing','FileNotFound')};
        const id=String(100+seq);vms.set(id,{id,name,power:'poweredOff',ip:null,template:false,snaps:[],numCpu:1,memoryMB:1024,annotation:'',...base()});
        registeredPaths.set(id,path);
        return {status:200,xml:task()};
      }
      case 'CreateImportSpec': {
        const descriptor=unesc(argId(/<ovfDescriptor>([\s\S]*?)<\/ovfDescriptor>/));
        stats.ovfDescriptors.push(descriptor);importHasIso=descriptor.includes('vmware.cdrom.iso');
        // CommonParams precede os campos específicos; ambos os valores podem ser vazios.
        const cisp=argId(/<cisp>([\s\S]*?)<\/cisp>/);
        for(const field of ['locale','deploymentOption','entityName']){
          if(!new RegExp('<'+field+'>[^<]*</'+field+'>|<'+field+'\\s*/>').test(cisp))
            return {status:500,xml:fault('Required property '+field+' is missing from data object of type OvfCreateImportSpecParams','InvalidRequest')};
        }
        if(!/^<locale(?:>[^<]*<\/locale>|\s*\/>)<deploymentOption(?:>[^<]*<\/deploymentOption>|\s*\/>)/.test(cisp))
          return {status:500,xml:fault('Invalid CommonParams order','InvalidRequest')};
        if(server.nativeImportSpecFault)return {status:200,xml:wrap('<CreateImportSpecResponse xmlns="urn:vim25"><returnval><error><fault xsi:type="DuplicateName"><name>existing</name></fault><localizedMessage>Duplicate VM name</localizedMessage></error></returnval></CreateImportSpecResponse>')};
        const entity=unesc(argId(/<entityName>([^<]*)<\/entityName>/));
        return {status:200,xml:wrap('<CreateImportSpecResponse xmlns="urn:vim25"><returnval><importSpec xsi:type="VirtualMachineImportSpec"><configSpec><name>'+esc(entity)+'</name></configSpec></importSpec><fileItem><deviceId>disk-1</deviceId><path>disk.vmdk</path><size>'+server.nfcSize+'</size><create>false</create></fileItem></returnval></CreateImportSpecResponse>')};
      }
      case 'ImportVApp': {
        if(!body.includes('<spec xsi:type="VirtualMachineImportSpec"')||!body.includes('<host type="HostSystem">ha-host</host>'))return {status:500,xml:fault('Invalid import spec','InvalidArgument')};
        const entity=unesc(argId(/<configSpec><name>([^<]*)<\/name>/));
        if([...vms.values()].some(vm=>vm.name===entity))return {status:500,xml:fault('Duplicate VM name','DuplicateName')};
        if(datastoreFiles.has(entity+'/'+entity+'.vmx'))return {status:500,xml:fault('VMX already exists','FileAlreadyExists')};
        // The standalone HostAgent uses a session-scoped MoRef of exactly 81 characters.
        activeLease='session['+randomUUID()+']'+randomUUID();activeLeaseSession=sid;leasePoll=0;leaseState='initializing';
        nfcLeaseIds.push(activeLease);
        // Exercise both NFC endpoints; direct ESXi commonly uses /ha-nfc/.
        nfcPath=(nfcLeaseIds.length%2===1?'/ha-nfc/':'/nfc/')+randomUUID()+'/disk-1.vmdk';
        return {status:200,xml:wrap('<ImportVAppResponse xmlns="urn:vim25"><returnval type="HttpNfcLease">'+activeLease+'</returnval></ImportVAppResponse>')};
      }
      case 'HttpNfcLeaseProgress':case 'HttpNfcLeaseComplete':case 'HttpNfcLeaseAbort':
        if(!activeLease||sid!==activeLeaseSession||unesc(thisId)!==activeLease)return {status:500,xml:fault('Invalid lease reference','ManagedObjectNotFound')};
        if(method==='HttpNfcLeaseProgress'&&leaseState!=='ready')return {status:500,xml:fault('Lease not ready','InvalidState')};
        if(method!=='HttpNfcLeaseProgress'){activeLease=null;activeLeaseSession='';nfcPath='';}
        return {status:200,xml:wrap('<'+method+'Response xmlns="urn:vim25"/>')};
      case 'Login': {
        const u = argId(/<userName>([^<]*)<\/userName>/); const p = unesc(argId(/<password>([^<]*)<\/password>/));
        if (u !== user || p !== password) return { status: 500, xml: fault('Cannot complete login due to an incorrect user name or password.', 'InvalidLogin') };
        stats.logins += 1; const sid = `sess-${++seq}`; sessions.add(sid); setCookie(`vmware_soap_session="${sid}"; Path=/; HttpOnly; Secure`);
        return { status: 200, xml: wrap(`<LoginResponse xmlns="urn:vim25"><returnval><key>${sid}</key><userName>${user}</userName></returnval></LoginResponse>`) };
      }
      case 'Logout': sessions.delete(sid);if(sid===activeLeaseSession){activeLease=null;activeLeaseSession='';nfcPath='';}return { status: 200, xml: wrap('<LogoutResponse xmlns="urn:vim25"/>') };
      case 'CreateContainerView': return { status: 200, xml: wrap(`<CreateContainerViewResponse xmlns="urn:vim25"><returnval type="ContainerView">view-${argId(/<type>([^<]+)<\/type>/)}</returnval></CreateContainerViewResponse>`) };
      case 'DestroyView': return { status: 200, xml: wrap('<DestroyViewResponse xmlns="urn:vim25"/>') };
      case 'RetrieveProperties':case 'RetrievePropertiesEx': {
        const type = argId(/<propSet><type>([^<]+)<\/type>/);
        const paths = [...body.matchAll(/<pathSet>([^<]+)<\/pathSet>/g)].map((m) => m[1]!);
        const view = body.match(/<obj type="ContainerView">view-([A-Za-z]+)</);
        const ids = view ? idsOfType(view[1]!) : [...body.matchAll(/<obj type="[^"]+">([^<]+)<\/obj>/g)].map(m=>m[1]!);
        if(type==='HttpNfcLease'&&(!activeLease||sid!==activeLeaseSession||ids.length!==1||unesc(ids[0]??'')!==activeLease))return {status:500,xml:fault('Invalid lease reference','ManagedObjectNotFound')};
        const tag=method==='RetrievePropertiesEx'?'objects':'returnval';
        const rv = ids.map((id) => ({ id, p: propsFor(type, id, paths) })).filter((x) => x.p !== ''||type==='HttpNfcLease').map((x) => `<${tag}><obj type="${type}">${x.id}</obj>${x.p}</${tag}>`).join('');
        return { status: 200, xml: wrap(`<${method}Response xmlns="urn:vim25">${method==='RetrievePropertiesEx'?'<returnval>'+rv+'</returnval>':rv}</${method}Response>`) };
      }
      default: break;
    }
    // operações de VM
    const vm = vms.get(thisId);
    const stateFault = () => ({ status: 500, xml: fault('The operation is not allowed in the current state.', 'InvalidPowerState') });
    if(method==='UnregisterVM'&&vm){if(vm.power!=='poweredOff')return stateFault();return {status:200,xml:wrap('<UnregisterVMResponse xmlns="urn:vim25"/>')};}
    if(method==='Destroy_Task'&&vm){if(vm.power!=='poweredOff')return stateFault();return {status:200,xml:task()};}
    if (method === 'PowerOnVM_Task' && vm) { if (vm.power === 'poweredOn') return stateFault(); vm.power = 'poweredOn'; return { status: 200, xml: task() }; }
    if (method === 'PowerOffVM_Task' && vm) { if (vm.power === 'poweredOff') return stateFault(); vm.power = 'poweredOff'; return { status: 200, xml: task() }; }
    if (method === 'SuspendVM_Task' && vm) { if (vm.power !== 'poweredOn') return stateFault(); vm.power = 'suspended'; return { status: 200, xml: task() }; }
    if ((method === 'ShutdownGuest' || method === 'RebootGuest') && vm) { if (vm.power !== 'poweredOn') return stateFault(); if (method === 'ShutdownGuest') vm.power = 'poweredOff'; return { status: 200, xml: wrap(`<${method}Response xmlns="urn:vim25"/>`) }; }
    if (method === 'ReconfigVM_Task' && vm) {
      const tag = (t: string) => body.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1];
      const order = ['name', 'guestId', 'annotation', 'numCPUs', 'numCoresPerSocket', 'memoryMB', 'memoryHotAddEnabled', 'cpuHotAddEnabled', 'deviceChange', 'cpuAllocation', 'memoryAllocation', 'extraConfig'];
      const pos = order.map((t) => body.indexOf(`<${t}>`)).filter((i) => i >= 0);
      if (pos.some((v, i) => i > 0 && v < pos[i - 1]!)) return { status: 500, xml: fault('Elements out of schema order', 'InvalidRequest') };
      const cpus = tag('numCPUs'); const mem = tag('memoryMB'); const cores = tag('numCoresPerSocket'); const gid = tag('guestId');
      const hw = cpus !== undefined || mem !== undefined || cores !== undefined || gid !== undefined || tag('memoryHotAddEnabled') !== undefined || tag('cpuHotAddEnabled') !== undefined;
      if (hw && vm.power !== 'poweredOff') return stateFault();
      if ((cpus ?? cores) !== undefined && (Number(cpus ?? vm.numCpu) % Number(cores ?? vm.coresPerSocket) !== 0)) return { status: 500, xml: fault('The number of cores per socket must divide the number of vCPUs.', 'InvalidArgument') };
      let newDevices: string[] | null = null;
      const dcs = [...body.matchAll(/<deviceChange>([\s\S]*?)<\/deviceChange>/g)];
      if (dcs.length) {
        const devs = [...vm.devices]; let seqKey = 9000;
        const bad = (m: string) => ({ status: 500, xml: fault(m, 'InvalidDeviceSpec') });
        const keyOf = (x: string) => Number(x.match(/<key>(-?\d+)<\/key>/)?.[1]);
        for (const m of dcs) {
          const blk = m[1]!; const op = blk.match(/<operation>(\w+)<\/operation>/)?.[1];
          const fo = blk.match(/<fileOperation>(\w+)<\/fileOperation>/)?.[1]; if (fo) stats.fileOps.push(fo);
          const dm = blk.match(/<device\b[\s\S]*<\/device>/)?.[0];
          if (!op || !dm) return bad('Invalid device spec');
          const xml = dm.replace(/^<device\b/, '<VirtualDevice').replace(/<\/device>$/, '</VirtualDevice>');
          const type = xml.match(/xsi:type="([^"]+)"/)?.[1] ?? '';
          if (vm.power !== 'poweredOff' && !/Cdrom|Floppy/.test(type)) return stateFault();
          const idx = devs.findIndex((d) => keyOf(d) === keyOf(xml));
          if (op === 'add') {
            const ck = xml.match(/<controllerKey>(\d+)<\/controllerKey>/)?.[1]; const un = xml.match(/<unitNumber>(\d+)<\/unitNumber>/)?.[1];
            if (ck !== undefined && devs.some((d) => d.match(/<controllerKey>(\d+)<\/controllerKey>/)?.[1] === ck && d.match(/<unitNumber>(\d+)<\/unitNumber>/)?.[1] === un)) return bad('The device unit number is already in use');
            const n = devs.filter((d) => d.includes(`xsi:type="${type}"`)).length;
            const label = type === 'VirtualDisk' ? `Hard disk ${n + 1}` : /Cdrom/.test(type) ? `CD/DVD drive ${n + 1}` : /Floppy/.test(type) ? `Floppy drive ${n + 1}` : /SCSI|LsiLogic|BusLogic/.test(type) ? `SCSI controller ${xml.match(/<busNumber>(\d+)/)?.[1]}` : `Network adapter ${devs.filter((d) => /xsi:type="Virtual(E1000|Vmxnet|PCNet)/.test(d)).length + 1}`;
            const summary = /Virtual(E1000|Vmxnet|PCNet)/.test(type) ? (xml.match(/<deviceName>([^<]*)</)?.[1] ?? '') : type;
            devs.push(xml.replace(/<key>-?\d+<\/key>/, `<key>${++seqKey}</key><deviceInfo><label>${label}</label><summary>${summary}</summary></deviceInfo>`));
          } else if (op === 'edit') { if (idx < 0) return bad('Unknown device key'); devs[idx] = xml; }
          else if (op === 'remove') { if (idx < 0) return bad('Unknown device key'); devs.splice(idx, 1); }
        }
        newDevices = devs;
      }
      const name = tag('name'); const note = tag('annotation');
      if (newDevices) vm.devices = newDevices;
      for (const m of body.matchAll(/<extraConfig><key>([^<]+)<\/key><value xsi:type="xsd:string">([^<]*)<\/value><\/extraConfig>/g)) vm.extra[m[1]!] = m[2]!;
      if (name !== undefined) vm.name = unesc(name);
      if (note !== undefined) vm.annotation = unesc(note);
      if (gid !== undefined) vm.guestId = gid;
      if (cpus !== undefined) vm.numCpu = Number(cpus);
      if (cores !== undefined) vm.coresPerSocket = Number(cores);
      if (mem !== undefined) vm.memoryMB = Number(mem);
      const mh = tag('memoryHotAddEnabled'); if (mh !== undefined) vm.memHotAdd = mh === 'true';
      const ch = tag('cpuHotAddEnabled'); if (ch !== undefined) vm.cpuHotAdd = ch === 'true';
      for (const [t, key] of [['cpuAllocation', 'cpuAlloc'], ['memoryAllocation', 'memAlloc']] as const) {
        const m = body.match(new RegExp(`<${t}><reservation>(-?\\d+)</reservation><limit>(-?\\d+)</limit><shares><shares>(\\d+)</shares><level>(\\w+)</level></shares></${t}>`));
        if (m) vm[key] = { reservation: Number(m[1]), limit: Number(m[2]), shares: Number(m[3]), level: m[4]! };
      }
      return { status: 200, xml: task() };
    }
    if (method === 'AcquireTicket' && vm) {
      if (vm.power !== 'poweredOn') return stateFault();
      const t = `cst-${++seq}`; consoleState.tickets.add(t);
      return { status: 200, xml: wrap(`<AcquireTicketResponse xmlns="urn:vim25"><returnval><ticket>${t}</ticket><cfgFile>[datastore1] ${vm.name}/${vm.name}.vmx</cfgFile><host>127.0.0.1</host><port>${(httpServer.address() as AddressInfo).port}</port><sslThumbprint>x</sslThumbprint></returnval></AcquireTicketResponse>`) };
    }
    if (method === 'SearchDatastoreSubFolders_Task') {
      return { status: 200, xml: task(false, '<val xsi:type="ArrayOfHostDatastoreBrowserSearchResults"><HostDatastoreBrowserSearchResults><datastore type="Datastore">datastore-1</datastore><folderPath>[datastore1] iso/</folderPath><file xsi:type="IsoImageFileInfo"><path>ubuntu-24.04.iso</path></file><file xsi:type="IsoImageFileInfo"><path>debian-12.iso</path></file></HostDatastoreBrowserSearchResults></val>') };
    }
    if (method === 'QueryConfigOption') {
      const g = (id: string, family: string, name: string, rec: number, max: number) => `<guestOSDescriptor><id>${id}</id><family>${family}</family><fullName>${name}</fullName><supportedMaxCPUs>128</supportedMaxCPUs><supportedMinMemMB>512</supportedMinMemMB><supportedMaxMemMB>${max}</supportedMaxMemMB><recommendedMemMB>${rec}</recommendedMemMB><supportsCpuHotAdd>true</supportsCpuHotAdd><supportsMemoryHotAdd>true</supportsMemoryHotAdd><supportedEthernetCard>E1000</supportedEthernetCard><supportedEthernetCard>E1000e</supportedEthernetCard><supportedEthernetCard>Vmxnet3</supportedEthernetCard></guestOSDescriptor>`;
      return { status: 200, xml: wrap(`<QueryConfigOptionResponse xmlns="urn:vim25"><returnval><version>vmx-13</version><description>ESXi 6.5</description>${g('windows2019srv_64Guest', 'windowsGuest', 'Microsoft Windows Server 2019 (64-bit)', 2048, 6128000)}${g('ubuntu64Guest', 'linuxGuest', 'Ubuntu Linux (64-bit)', 1024, 6128000)}${g('centos7_64Guest', 'linuxGuest', 'CentOS 7 (64-bit)', 1024, 6128000)}${g('otherGuest64', 'otherGuestFamily', 'Other (64-bit)', 1024, 6128000)}<guestOSDefaultIndex>0</guestOSDefaultIndex><hardwareOptions><hwVersion>13</hwVersion>${[1, 2, 3, 4, 5, 6, 7, 8, 12, 16].map((n) => `<numCPU>${n}</numCPU>`).join('')}<numCoresPerSocket><min>1</min><max>16</max><defaultValue>1</defaultValue></numCoresPerSocket><memoryMB><min>4</min><max>6128000</max><defaultValue>1024</defaultValue></memoryMB></hardwareOptions></returnval></QueryConfigOptionResponse>`) };
    }
    if (method === 'CreateSnapshot_Task' && vm) {
      const name = unesc(argId(/<name>([^<]*)<\/name>/)); const description = unesc(argId(/<description>([^<]*)<\/description>/));
      vm.snaps.push({ id: `snap-${++seq}`, name, description, parent: vm.snaps.at(-1)?.id ?? null, createdAt: '2026-12-13T12:00:00.000Z' });
      return { status: 200, xml: task() };
    }
    if (method === 'RevertToSnapshot_Task' || method === 'RemoveSnapshot_Task') {
      for (const v of vms.values()) {
        const s = v.snaps.find((x) => x.id === thisId);
        if (!s) continue;
        if (method === 'RemoveSnapshot_Task') { v.snaps = v.snaps.filter((x) => x !== s).map((x) => (x.parent === s.id ? { ...x, parent: s.parent } : x)); }
        return { status: 200, xml: task() };
      }
      return { status: 500, xml: fault('The object has already been deleted or has not been completely created', 'ManagedObjectNotFound') };
    }
    return { status: 500, xml: fault(`Method ${method} not supported by the fake`, 'MethodNotFound') };
  };

  const httpServer = https.createServer({ cert, key }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('error',()=>undefined);
    req.on('end', () => {
      stats.requests += 1;
      if (server.hangRequests) return; // nunca responde (teste de timeout)
      const body = Buffer.concat(chunks).toString('utf8');
      const method = body.match(/<(\w+) xmlns="urn:vim25">/)?.[1] ?? '';
      stats.methods.push(method);
      const hdr: Record<string, string | string[]> = { 'Content-Type': 'text/xml; charset=utf-8' };
      if(req.url?.startsWith('/folder/')||req.url?.startsWith('/nfc/')||req.url?.startsWith('/ha-nfc/')){
        const sid=(req.headers.cookie??'').match(/vmware_soap_session="?([^";]+)/)?.[1];
        if(!sid||!sessions.has(sid)){res.writeHead(403);res.end();return;}
        if(req.url.startsWith('/nfc/')||req.url.startsWith('/ha-nfc/')){
          if(!activeLease||sid!==activeLeaseSession||req.url!==nfcPath){res.writeHead(404);res.end();return;}
          stats.fileOps.push(req.url);
          if(req.method!=='POST'||req.headers['content-type']!=='application/x-vnd.vmware-streamVmdk'){res.writeHead(400);res.end();return;}
          stats.nfcUploadSessions.push(sid);nfcUploaded.push(Buffer.concat(chunks));res.writeHead(200);res.end();return;
        }
        stats.folderRequests++;
        const url=new URL(req.url,'https://localhost');
        const path=decodeURIComponent(url.pathname.slice('/folder/'.length));
        if(url.searchParams.get('dsName')!=='datastore1'||url.searchParams.get('dcPath')!=='ha-datacenter'){res.writeHead(400);res.end();return;}
        if(req.method==='GET'){
          if(server.folderProbeUnsupported&&!path.includes('/')||server.folderProbeUnsupported&&path.endsWith('/')){res.writeHead(405);res.end();return;}
          if(datastoreFolders.has(path.replace(/\/$/,''))){res.writeHead(200,{'Content-Type':'text/html'});res.end('<html>Datastore directory</html>');return;}
          const file=datastoreFiles.get(path);if(!file){res.writeHead(404);res.end();return;}
          res.writeHead(200,{'Content-Length':file.length});res.end(file);return;
        }
        if(req.method==='PUT'){
          if(datastoreFiles.has(path)){res.writeHead(412);res.end();return;}
          datastoreFiles.set(path,Buffer.concat(chunks));res.writeHead(201);res.end();return;
        }
      }
      if (req.url !== '/sdk') { res.writeHead(404); res.end('not found'); return; }
      const sid = (req.headers.cookie ?? '').match(/vmware_soap_session="?([^";]+)/)?.[1];
      if (method !== 'RetrieveServiceContent' && method !== 'Login') {
        if (!sid || !sessions.has(sid)) { res.writeHead(500, hdr); res.end(fault('The session is not authenticated.', 'NotAuthenticated')); return; }
      }
      if (MUTATING.test(method)) stats.mutations.push(method);
      if(sid)stats.soapSessions.push({method,type:body.match(/<propSet><type>([^<]+)<\/type>/)?.[1]??'',session:sid});
      const out = handle(method, body, (c) => { hdr['Set-Cookie'] = c; },sid??'');
      res.writeHead(out.status, hdr); res.end(out.xml);
    });
  });
  const consoleState: FakeConsole = { connections: 0, clientCutTexts: [], keys: [], pointers: [], tickets: new Set(), versionsSeen: [], requireProtocol: false, sendCutText: () => undefined };
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => (p.has('binary') ? 'binary' : false) });
  httpServer.on('upgrade', (req, socket, head) => {
    const t = decodeURIComponent((req.url ?? '').replace(/^\/ticket\//, ''));
    if (!consoleState.tickets.has(t) || (consoleState.requireProtocol && !String(req.headers['sec-websocket-protocol'] ?? '').includes('binary'))) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
    consoleState.tickets.delete(t); // ticket de uso único
    wss.handleUpgrade(req, socket, head, (ws) => startRfb(ws, consoleState));
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));

  const server: FakeEsxi = {
    host: '127.0.0.1', port: (httpServer.address() as AddressInfo).port,
    fingerprint: sha256Fingerprint(new X509Certificate(cert).raw), user, password, vms, datastoreFiles, datastoreFolders, nfcUploaded, nfcLeaseIds, stats, defaultDevices, console: consoleState,
    expireSessions: () => sessions.clear(), failTasks: false, omitDatastoreUncommitted:false, hangRequests: false,folderProbeUnsupported:false,rejectUnfilteredRootSearch:false,rejectDatastoreSearch:false,omitDatastoreBrowser:false,nativeImportSpecFault:false,nativeImportLeaseFault:false,nfcSize:4,nfcInitializationSteps:[],omitNfcState:false,
    close: () => new Promise((r) => { httpServer.closeAllConnections(); httpServer.close(() => r()); }),
  };
  return server;
}

/** Servidor RFB (VNC) mínimo para testar o console: Raw 320x200, teclas/mouse/área de transferência registrados. */
function startRfb(ws: Ws, st: FakeConsole): void {
  st.connections += 1;
  let buf = Buffer.alloc(0); let state: 'version' | 'sec' | 'init' | 'run' = 'version';
  let shifts = { r: 16, g: 8, b: 0, bpp: 32 }; let dirty = false; let sentFirst = false;
  const W = 320; const H = 200;
  st.sendCutText = (text: string) => { const t = Buffer.from(text, 'latin1'); const h = Buffer.alloc(8); h[0] = 3; h.writeUInt32BE(t.length, 4); ws.send(Buffer.concat([h, t])); };
  ws.send(Buffer.from('RFB 003.008\n'));
  const update = () => {
    const px = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = ((Math.floor((x * 255) / W) << shifts.r) | (Math.floor((y * 255) / H) << shifts.g) | ((dirty ? 255 : 64) << shifts.b)) >>> 0;
      px.writeUInt32LE(v, (y * W + x) * 4);
    }
    const head = Buffer.alloc(16); head[0] = 0; head.writeUInt16BE(1, 2); head.writeUInt16BE(0, 4); head.writeUInt16BE(0, 6); head.writeUInt16BE(W, 8); head.writeUInt16BE(H, 10); head.writeInt32BE(0, 12);
    ws.send(Buffer.concat([head, px])); dirty = false; sentFirst = true;
  };
  const pump = () => {
    for (;;) {
      if (state === 'version') { if (buf.length < 12) return; st.versionsSeen.push(buf.subarray(0, 12).toString().trim()); buf = buf.subarray(12); ws.send(Buffer.from([1, 1])); state = 'sec'; continue; }
      if (state === 'sec') { if (buf.length < 1) return; buf = buf.subarray(1); ws.send(Buffer.alloc(4)); state = 'init'; continue; }
      if (state === 'init') {
        if (buf.length < 1) return; buf = buf.subarray(1);
        const name = Buffer.from('fake-vm'); const h = Buffer.alloc(24);
        h.writeUInt16BE(W, 0); h.writeUInt16BE(H, 2); h[4] = 32; h[5] = 24; h[6] = 0; h[7] = 1; h.writeUInt16BE(255, 8); h.writeUInt16BE(255, 10); h.writeUInt16BE(255, 12); h[14] = 16; h[15] = 8; h[16] = 0; h.writeUInt32BE(name.length, 20);
        ws.send(Buffer.concat([h, name])); state = 'run'; continue;
      }
      if (buf.length < 1) return;
      const type = buf[0]!;
      const need = type === 0 ? 20 : type === 2 ? (buf.length >= 4 ? 4 + 4 * buf.readUInt16BE(2) : 4) : type === 3 ? 10 : type === 4 ? 8 : type === 5 ? 6 : type === 6 ? (buf.length >= 8 ? 8 + buf.readUInt32BE(4) : 8) : -1;
      if (need < 0) { ws.close(); return; }
      if (buf.length < need || (type === 2 && buf.length < 4) || (type === 6 && buf.length < 8)) return;
      const m = buf.subarray(0, need); buf = buf.subarray(need);
      if (type === 0) shifts = { bpp: m[4]!, r: m[14]!, g: m[15]!, b: m[16]! };
      else if (type === 3) { if (m[1] === 0 || dirty || !sentFirst) update(); }
      else if (type === 4) { st.keys.push({ down: m[1] === 1, key: m.readUInt32BE(4) }); dirty = true; }
      else if (type === 5) st.pointers.push({ mask: m[1]!, x: m.readUInt16BE(2), y: m.readUInt16BE(4) });
      else if (type === 6) st.clientCutTexts.push(m.subarray(8).toString('latin1'));
    }
  };
  ws.on('message', (d: Buffer) => { buf = Buffer.concat([buf, d]); pump(); });
}
