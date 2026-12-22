import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DockerFilesTabRequest, DockerRequest, SftpOpenRequest, SshProfileDTO } from '@ivm/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { DockerFilesWindow } from './views/DockerFilesWindow';
import { DockerView } from './views/DockerView';
import { dockerServerCatalogKey } from './views/docker-server-catalog';

const original = window.ivm;
afterEach(() => { cleanup(); localStorage.removeItem('ivm.docker.workspace'); localStorage.removeItem('ivm.docker.machines.v1'); localStorage.removeItem(dockerServerCatalogKey); vi.restoreAllMocks(); window.ivm = original; });
const id = 'a'.repeat(64);
const serviceId = 'b'.repeat(25);
const profile: SshProfileDTO = { id: 'ssh', name: 'Docker', username: 'admin', host: 'host', port: 22,
  authType: 'key', hasSecret: true, hasPassphrase: false, hostKeyStatus: 'trusted', createdAt: '', updatedAt: '' };
const pendingProfile: SshProfileDTO = { ...profile, id: 'pending', hostKeyStatus: 'pending' };
function setup(profiles: SshProfileDTO[] = [profile, pendingProfile], seedCatalog = true) {
  if (seedCatalog && localStorage.getItem(dockerServerCatalogKey) === null)
    localStorage.setItem(dockerServerCatalogKey, JSON.stringify(profiles.map(p=>p.id)));
  const docker = vi.fn(async ({ action }: DockerRequest) => ({
    ok: true as const, data: { logs: action === 'create' ? '{}' : 'stdout', rows: action === 'services' || action==='machineServices'
      ? [[serviceId,'shop_web','nginx','replicated','1/1','']]
      : [[id,'local','php','running','Up','','site',''], ['c'.repeat(64),'task','nginx','running','Up','','','shop_web']] },
  }));
  window.ivm = { ...original, docker, listSshProfiles: async () => ({ ok: true, data: profiles }) };
  render(<DockerView onNotice={vi.fn()} onServers={vi.fn()} refresh={0} />);
  return docker;
}
it('exige chave confirmada, filtra Compose e protege tarefas Swarm', async () => {
  const docker = setup();
  await screen.findAllByRole('option', { name: /admin@host/ });
  const select = screen.getByLabelText('Servidor Docker');
  fireEvent.change(select, { target: { value: 'pending' } });
  expect(docker).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: 'ssh' } });
  await screen.findByText('task');
  expect(screen.getAllByText('Parar')).toHaveLength(1);
  fireEvent.click(screen.getByText('Compose'));
  await screen.findByText('local');
  expect(screen.queryByText('task')).toBeNull();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByText('Parar'));
  expect(docker).toHaveBeenCalledTimes(2);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByText('Parar'));
  await waitFor(() => expect(docker).toHaveBeenCalledWith(expect.objectContaining({ id, profileId: 'ssh', action: 'stop' })));
});
it('ajusta réplicas pelo ID do serviço selecionado', async () => {
  const docker = setup();
  await screen.findAllByRole('option', { name: /admin@host/ });
  fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
  fireEvent.click(screen.getByText('Serviços Swarm'));
  fireEvent.click(await screen.findByText('Escalar'));
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByText('Aplicar'));
  await waitFor(() => expect(docker).toHaveBeenCalledWith({ action: 'scale', profileId: 'ssh', id: serviceId, replicas: 3 }));
});
it('confirma criação no perfil escolhido e envia a configuração apenas após aprovação', async () => {
  const dialog = HTMLDialogElement.prototype;
  const open = dialog.showModal, close = dialog.close;
  dialog.showModal = function () { this.setAttribute('open', ''); };
  dialog.close = function () { this.removeAttribute('open'); };
  try {
    const docker = setup();
    await screen.findAllByRole('option', { name: /admin@host/ });
    fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
    await screen.findByText('local');
    fireEvent.click(screen.getByText('＋ Criar container'));
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'web' } });
    fireEvent.change(screen.getByLabelText('Imagem'), { target: { value: 'nginx:alpine' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Criar container' }));
    expect(docker).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Criar container' }));
    await waitFor(() => expect(docker).toHaveBeenCalledWith(expect.objectContaining({
      action: 'create', profileId: 'ssh', spec: expect.objectContaining({ name: 'web', image: 'nginx:alpine' }),
    })));
  } finally { cleanup(); dialog.showModal = open; dialog.close = close; }
});

it('edita a stack externa usando o YAML importado, sem implantar ao abrir', async () => {
  const dialog = HTMLDialogElement.prototype;
  const open = dialog.showModal, close = dialog.close;
  dialog.showModal = function () { this.setAttribute('open', ''); };
  dialog.close = function () { this.removeAttribute('open'); };
  try {
    const docker = setup();
    const path = '/var/lib/docker/volumes/portainer_data/_data/compose/5/docker-compose.yml';
    const yaml = 'services:\n  web:\n    image: nginx:alpine\n';
    const external = { name: 'loja', kind: 'stack', revision: 'snapshot', importRequired: true, sourceCandidates: [path], yaml: '' };
    docker.mockImplementation(async ({ action }) => ({
      ok: true, data: { rows: action === 'stacks' ? [['loja','1']] : [], logs:
        action === 'readProject' ? JSON.stringify(external)
        : action === 'loadProjectFile' ? JSON.stringify({ ...external, yaml, sourcePath: path, sourceHash: 'hash' }) : '{}' },
    }));
    await screen.findAllByRole('option', { name: /admin@host/ });
    fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
    fireEvent.click(screen.getByText('Stacks'));
    fireEvent.click(await screen.findByText('Editar YAML'));
    const select = await screen.findByLabelText('Arquivos encontrados');
    expect((screen.getByLabelText('Definição YAML') as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(select, { target: { value: path } });
    fireEvent.click(screen.getByText('Abrir do servidor'));
    await waitFor(() => expect((screen.getByLabelText('Definição YAML') as HTMLTextAreaElement).value).toBe(yaml));
    expect(docker.mock.calls.some(([req]) => req.action === 'deploy')).toBe(false);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByText('Validar e implantar'));
    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(docker).toHaveBeenCalledWith(expect.objectContaining({
      action: 'deploy', profileId: 'ssh', spec: expect.objectContaining({ name: 'loja', yaml, revision: 'snapshot', sourcePath: path }),
    })));
  } finally { cleanup(); dialog.showModal = open; dialog.close = close; }
});

it('seleciona linhas com Ctrl e Shift, preserva a seleção no botão direito e confirma ações em lote', async () => {
  const docker = setup();
  const other = 'd'.repeat(64);
  const task = 'c'.repeat(64);
  docker.mockImplementation(async ({ action }) => ({
    ok: true, data: { logs: '', rows: action === 'containers' ? [
      [id,'web','nginx','running','Up','','',''],
      [other,'db','postgres','running','Up','','',''],
      [task,'swarm-task','nginx','running','Up','','','web_service'],
    ] : [] },
  }));
  await screen.findAllByRole('option', { name: /admin@host/ });
  fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
  const web = (await screen.findByText('web')).closest('tr')!;
  const db = screen.getByText('db').closest('tr')!;
  const swarm = screen.getByText('swarm-task').closest('tr')!;
  fireEvent.click(web);
  fireEvent.click(db, { ctrlKey: true });
  expect(web.getAttribute('aria-selected')).toBe('true');
  expect(db.getAttribute('aria-selected')).toBe('true');
  expect(swarm.getAttribute('aria-selected')).toBe('false');
  fireEvent.contextMenu(db, { clientX: 80, clientY: 80 });
  expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('2 itens selecionados');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Parar selecionados' }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(docker.mock.calls.filter(([r]) => r.action === 'stop')).toHaveLength(0);
  fireEvent.click(web);
  fireEvent.click(swarm, { shiftKey: true });
  expect(swarm.getAttribute('aria-selected')).toBe('true');
  fireEvent.contextMenu(swarm);
  expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'Parar selecionados' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar todos os itens visíveis' }));
  expect(web.getAttribute('aria-selected')).toBe('false');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar todos os itens visíveis' }));
  expect(web.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(web);
  fireEvent.click(db, { shiftKey: true });
  confirm.mockReturnValue(true);
  fireEvent.contextMenu(db);
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Parar selecionados' }));
  await waitFor(() => expect(docker.mock.calls.filter(([r]) => r.action === 'stop').map(([r]) => r.id)).toEqual([id, other]));
  expect(confirm).toHaveBeenCalledTimes(2);
});

it('oferece inspeção e exclusão de recursos por ID e protege redes padrão', async () => {
  const docker = setup();
  const nid = 'z'.repeat(25);
  const img = 'sha256:' + id;
  docker.mockImplementation(async ({ action }) => ({
    ok: true, data: { logs: action === 'inspectNetwork' ? '{"Driver":"overlay"}' : '', rows:
      action === 'networks' ? [['public','overlay','swarm',nid], ['bridge','bridge','local',id]]
      : action === 'images' ? [['nginx','alpine',img,'10 MB','1 day']]
      : action === 'volumes' ? [['data','local','local']] : [] },
  }));
  await screen.findAllByRole('option', { name: /admin@host/ });
  fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
  fireEvent.click(screen.getByText('Redes'));
  const publicRow = (await screen.findByText('public')).closest('tr')!;
  const bridge = screen.getAllByText('bridge')[0]!.closest('tr')!;
  fireEvent.contextMenu(bridge);
  expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'Remover' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  fireEvent.keyDown(publicRow, { key: 'F10', shiftKey: true });
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Inspecionar' }));
  await screen.findByText(/"Driver": "overlay"/);
  expect(docker).toHaveBeenCalledWith({ action:'inspectNetwork', profileId:'ssh', id:nid });
  fireEvent.click(screen.getByText('Imagens'));
  const imageRow = (await screen.findByText('nginx')).closest('tr')!;
  fireEvent.contextMenu(imageRow);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Remover' }));
  await waitFor(() => expect(docker).toHaveBeenCalledWith({ action:'removeImage', profileId:'ssh', id:img }));
  await waitFor(() => expect((screen.getByRole('button', { name:'Volumes' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByText('Volumes'));
  fireEvent.contextMenu((await screen.findByText('data')).closest('tr')!);
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name:'Remover' }));
  await waitFor(() => expect(docker).toHaveBeenCalledWith({ action:'removeVolume', profileId:'ssh', id:'data' }));
  expect(confirm.mock.calls[1]?.[0]).toContain('permanentemente');
});

it('remove somente containers individuais parados e limpa seleção ao filtrar', async () => {
  const docker = setup();
  const other = 'e'.repeat(64);
  docker.mockImplementation(async ({ action }) => ({
    ok: true, data: { logs: '', rows: action === 'containers' ? [
      [id,'a-web','nginx','exited','Exited','','',''],
      [other,'b-db','postgres','created','Created','','',''],
      ['f'.repeat(64),'c-compose','nginx','exited','Exited','','site',''],
    ] : [] },
  }));
  await screen.findAllByRole('option', { name: /admin@host/ });
  fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
  const web = (await screen.findByText('a-web')).closest('tr')!;
  fireEvent.click(screen.getByRole('checkbox', { name:'Selecionar todos os itens visíveis' }));
  expect(screen.queryByRole('button', { name:'Remover selecionados' })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a-web' } });
  expect(web.getAttribute('aria-selected')).toBe('false');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(web);
  fireEvent.click(screen.getByText('b-db').closest('tr')!, { ctrlKey: true });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name:'Remover selecionados' }));
  await waitFor(() => expect(docker.mock.calls.filter(([r]) => r.action === 'remove').map(([r]) => r)).toEqual([
    { action:'remove', profileId:'ssh', id, spec:{ name:'a-web' } },
    { action:'remove', profileId:'ssh', id:other, spec:{ name:'b-db' } },
  ]));
});

it('restaura servidor confiável e aba ativa em uma nova abertura', async () => {
  localStorage.setItem('ivm.docker.workspace', JSON.stringify({ profileId: 'ssh', page: 'services' }));
  const docker = setup();
  await screen.findByText('shop_web');
  expect(docker).toHaveBeenCalledWith({ profileId: 'ssh', action: 'services' });
  expect((screen.getByLabelText('Servidor Docker') as HTMLSelectElement).value).toBe('ssh');
  expect(screen.getByRole('button', { name: 'Serviços Swarm' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Containers' }));
  await screen.findByText('task');
  expect(JSON.parse(localStorage.getItem('ivm.docker.workspace')!)).toEqual({ profileId: 'ssh', page: 'containers' });
});
it('não conecta automaticamente a um perfil salvo cuja chave já não é confiável', async () => {
  localStorage.setItem('ivm.docker.workspace', JSON.stringify({ profileId: 'pending', page: 'services' }));
  const docker = setup();
  await screen.findAllByRole('option', { name: /admin@host/ });
  expect(docker).not.toHaveBeenCalled();
  expect((screen.getByLabelText('Servidor Docker') as HTMLSelectElement).value).toBe('');
});

it('abre uma máquina identificada pelo nome e restaura a aba individual', async () => {
  const docker = setup();
  await screen.findAllByRole('option', { name: /admin@host/ });
  fireEvent.change(screen.getByLabelText('Servidor Docker'), { target: { value: 'ssh' } });
  await screen.findByText('local');
  fireEvent.click(screen.getByRole('button',{name:'Máquinas virtuais'}));
  const machine=await screen.findByRole('button',{name:'Máquina local — Em execução'});
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByRole('columnheader',{name:'Imagem'})).toBeNull();
  fireEvent.click(machine);
  expect(screen.getByRole('button',{name:'Máquina shop_web — Em execução'})).toBeTruthy();
  expect(within(screen.getByRole('toolbar',{name:'Ações de local'})).getByRole('button',{name:'Arquivos'})).toBeTruthy();
  expect(screen.getByRole('button',{name:'local'}).getAttribute('aria-pressed')).toBe('true');
  expect(JSON.parse(localStorage.getItem('ivm.docker.workspace')!)).toEqual({profileId:'ssh',page:'machines',machineId:'container:local'});
  expect(docker).toHaveBeenCalledWith({profileId:'ssh',action:'containers'});
});

it('altera rede explicitamente e atualiza a lista de conexões', async () => {
  const dialog = HTMLDialogElement.prototype;
  const open = dialog.showModal, close = dialog.close;
  dialog.showModal = function () { this.setAttribute('open', ''); };
  dialog.close = function () { this.removeAttribute('open'); };
  try {
    const docker=setup();
    const nid='a'.repeat(64);
    let attached=false;
    docker.mockImplementation(async ({action})=>{
      if(action==='connectNetwork')attached=true;
      return {ok:true,data:{rows:action==='containers'?[[id,'machine','nginx','running','Up','','','']]:[],
        logs:action==='readNetworks'?JSON.stringify({revision:'r',networks:[{id:nid,name:'rede-teste',driver:'bridge',scope:'local',attached,allowed:true}]}):''}};
    });
    await screen.findAllByRole('option',{name:/admin@host/});
    fireEvent.change(screen.getByLabelText('Servidor Docker'),{target:{value:'ssh'}});
    fireEvent.click(await screen.findByRole('button',{name:'Gerenciar redes'}));
    await screen.findByText('rede-teste');
    vi.spyOn(window,'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button',{name:'Conectar'}));
    expect(docker.mock.calls.some(([r])=>r.action==='connectNetwork')).toBe(false);
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button',{name:'Conectar'}));
    await screen.findByText('Conectado');
    expect(docker).toHaveBeenCalledWith({profileId:'ssh',id,action:'connectNetwork',spec:{name:'machine',networkTarget:'container',networkId:nid,revision:'r'}});
  } finally {cleanup();dialog.showModal=open;dialog.close=close;}
});

it('solicita confirmação e destino explícito antes do backup',async()=>{
  const dialog=HTMLDialogElement.prototype;
  const open=dialog.showModal,close=dialog.close;
  dialog.showModal=function(){this.setAttribute('open','');};
  dialog.close=function(){this.removeAttribute('open');};
  try {
    const docker=setup();
    docker.mockImplementation(async ({action})=>({ok:true,data:{rows:action==='containers'?[[id,'machine','nginx','exited','Exited','','','']]:[],
      logs:action==='backupContainer'?JSON.stringify({path:'/backup/result.tar.gz',sha256:'b'.repeat(64),size:4096}):''}}));
    await screen.findAllByRole('option',{name:/admin@host/});
    fireEvent.change(screen.getByLabelText('Servidor Docker'),{target:{value:'ssh'}});
    fireEvent.click(await screen.findByRole('button',{name:'Backup'}));
    fireEvent.change(screen.getByLabelText('Destino'),{target:{value:'remote'}});
    fireEvent.change(screen.getByLabelText('Pasta remota existente'),{target:{value:'/backup'}});
    vi.spyOn(window,'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button',{name:'Gerar backup'}));
    expect(docker.mock.calls.some(([r])=>r.action==='backupContainer')).toBe(false);
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button',{name:'Gerar backup'}));
    await screen.findByText('Backup verificado');
    expect(docker).toHaveBeenCalledWith({profileId:'ssh',id,action:'backupContainer',spec:{name:'machine',destinationType:'remote',destination:'/backup'}});
  } finally {cleanup();dialog.showModal=open;dialog.close=close;}
});

it('separa o inventário de máquinas da tabela técnica e memoriza a máquina ativa', async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines',machineId:id}));
  const docker=setup();
  const running=await screen.findByRole('button',{name:'Máquina local — Em execução'});
  const task=screen.getByRole('button',{name:'Máquina shop_web — Em execução'});
  expect(running.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByRole('table')).toBeNull();
  const inventory=screen.getByRole('complementary',{name:'Inventário de máquinas'});
  expect(within(inventory).queryByText('php')).toBeNull();
  expect(within(inventory).queryByRole('button',{name:'Parar'})).toBeNull();
  fireEvent.click(task);
  expect(screen.getByRole('button',{name:'shop_web'}).getAttribute('aria-pressed')).toBe('true');
  expect(within(screen.getByRole('toolbar',{name:'Ações de shop_web'})).getByRole('button',{name:'Parar'})).toBeTruthy();
  expect(screen.getByRole('button',{name:'local'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'local'}));
  expect(screen.getByRole('toolbar',{name:'Ações de local'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Containers'}));
  await screen.findByRole('table');
  expect(screen.getByRole('columnheader',{name:'Imagem'})).toBeTruthy();
  expect(docker.mock.calls.every(([req])=>['containers','machineServices'].includes(req.action))).toBe(true);
});

it('mostra estados traduzidos, filtra por nome e permite menu contextual e seleção múltipla no inventário',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines'}));
  const docker=setup();
  const other='e'.repeat(64);
  docker.mockImplementation(async ({action})=>({ok:true,data:{logs:'',rows:action==='containers'?[
    [id,'web','nginx','running','Up','','','','bridge'],
    [other,'db','postgres','exited','Exited','','','','bridge'],
    ['f'.repeat(64),'tarefa','nginx','paused','Paused','','','service','overlay'],
  ]:[]}}));
  const web=await screen.findByRole('button',{name:'Máquina web — Em execução'});
  expect(screen.queryByRole('button',{name:'Máquina db — Desligada'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'＋ Adicionar existente'}));
  const db=screen.getByRole('button',{name:'Máquina db — Desligada'});
  expect(screen.queryByRole('button',{name:'Máquina tarefa — Pausada'})).toBeNull();
  fireEvent.click(db);
  expect(within(screen.getByRole('toolbar',{name:'Ações de db'})).getByRole('button',{name:'Iniciar'})).toBeTruthy();
  expect(within(screen.getByRole('toolbar',{name:'Ações de db'})).getByRole('button',{name:'Arquivos'})).toBeTruthy();
  fireEvent.contextMenu(db);
  expect(within(screen.getByRole('menu',{name:'db'})).getByRole('menuitem',{name:'Editar'})).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('menu'),{key:'Escape'});
  fireEvent.click(web,{ctrlKey:true});
  expect(screen.getByText('2 máquinas selecionadas')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Parar selecionados'})).toBeNull();
  fireEvent.change(screen.getByRole('searchbox',{name:'Buscar máquina'}),{target:{value:'nginx'}});
  expect(screen.getByText('Nenhuma máquina encontrada.')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox',{name:'Buscar máquina'}),{target:{value:'web'}});
  expect(screen.getByRole('button',{name:'Máquina web — Em execução'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Máquina db — Desligada'})).toBeNull();
});

it('agrupa tarefas Swarm, esconde histórico e mantém serviço fixado após escalar para zero e recriar tarefas',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines'}));
  const docker=setup();
  let replicas=2, generation=0;
  docker.mockImplementation(async ({action,spec})=>{
    if(action==='servicePower'){replicas=spec?.desiredReplicas??replicas;generation++;}
    const tasks=replicas?[
      ['c'.repeat(64),'shop_web.1.'+generation,'nginx','running','Up','','','shop_web','public'],
      ['d'.repeat(64),'shop_web.2.'+generation,'nginx','running','Up','','','shop_web','public'],
    ]:[];
    return {ok:true,data:{logs:'{}',rows:action==='machineServices'?[[serviceId,'shop_web','nginx','replicated',replicas+'/'+replicas,'']]:
      action==='containers'?[...tasks,['e'.repeat(64),'shop_web.1.old','nginx','exited','Exited','','','shop_web','public'],
        [id,'old-independent','nginx','exited','Exited','','','','bridge']]:[]}};
  });
  const machine=await screen.findByRole('button',{name:'Máquina shop_web — Em execução'});
  expect(screen.queryByRole('button',{name:/Máquina shop_web\.1/})).toBeNull();
  expect(screen.queryByRole('button',{name:'Máquina old-independent — Desligada'})).toBeNull();
  fireEvent.click(machine);
  let toolbar=screen.getByRole('toolbar',{name:'Ações de shop_web'});
  for(const name of ['Parar','Reiniciar','Arquivos','Redes','Backup','Fixar na lista'])expect(within(toolbar).getByRole('button',{name})).toBeTruthy();
  fireEvent.click(within(toolbar).getByRole('button',{name:'Arquivos'}));
  const chooser=screen.getByRole('dialog',{name:'Selecionar tarefa de shop_web'});
  expect(within(chooser).getByRole('button',{name:'shop_web.1.0'})).toBeTruthy();
  expect(within(chooser).getByRole('button',{name:'shop_web.2.0'})).toBeTruthy();
  fireEvent.click(within(chooser).getByRole('button',{name:'Cancelar'}));
  fireEvent.click(within(toolbar).getByRole('button',{name:'Fixar na lista'}));
  vi.spyOn(window,'confirm').mockReturnValue(true);
  fireEvent.click(within(toolbar).getByRole('button',{name:'Parar'}));
  await screen.findByRole('button',{name:'Máquina shop_web — Desligada'});
  expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'servicePower',spec:{name:'shop_web',power:'stop',expectedReplicas:2,desiredReplicas:0}});
  toolbar=screen.getByRole('toolbar',{name:'Ações de shop_web'});
  fireEvent.click(within(toolbar).getByRole('button',{name:'Iniciar'}));
  await screen.findByRole('button',{name:'Máquina shop_web — Em execução'});
  expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'servicePower',spec:{name:'shop_web',power:'start',expectedReplicas:0,desiredReplicas:2}});
  expect(JSON.parse(localStorage.getItem('ivm.docker.machines.v1')!).ssh.pins[0].key).toBe('swarm:shop_web');
  expect(docker.mock.calls.some(([r])=>r.action==='stop'||r.action==='start')).toBe(false);
});

it('fixa um container por nome, restaura a preferência, exibe ausentes e permite desafixar',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines'}));
  localStorage.setItem('ivm.docker.machines.v1',JSON.stringify({ssh:{pins:[{key:'container:db',name:'db',image:'postgres'},{key:'container:ausente',name:'ausente',image:'busybox'}],replicas:{}}}));
  const docker=setup();
  docker.mockImplementation(async ({action})=>({ok:true,data:{logs:'',rows:action==='containers'?[
    ['d'.repeat(64),'db','postgres','exited','Exited','','','','bridge'],
    ['e'.repeat(64),'old','nginx','exited','Exited','','','','bridge']]:[]}}));
  const db=await screen.findByRole('button',{name:'Máquina db — Desligada'});
  expect(screen.queryByRole('button',{name:'Máquina old — Desligada'})).toBeNull();
  fireEvent.click(db);
  expect(within(screen.getByRole('toolbar',{name:'Ações de db'})).getByRole('button',{name:'Iniciar'})).toBeTruthy();
  const missing=screen.getByRole('button',{name:'Máquina ausente — Indisponível'});
  fireEvent.click(missing);
  const bar=screen.getByRole('toolbar',{name:'Ações de ausente'});
  expect(within(bar).queryByRole('button',{name:'Iniciar'})).toBeNull();
  fireEvent.click(within(bar).getByRole('button',{name:'Desafixar'}));
  expect(screen.queryByRole('button',{name:'Máquina ausente — Indisponível'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'＋ Adicionar existente'}));
  expect(screen.getByRole('button',{name:'Máquina old — Desligada'})).toBeTruthy();
});

it('encaminha redes e backup ao ID do serviço Swarm, nunca ao ID da tarefa',async()=>{
  const dlg=HTMLDialogElement.prototype,open=dlg.showModal,close=dlg.close;
  dlg.showModal=function(){this.setAttribute('open','');};dlg.close=function(){this.removeAttribute('open');};
  try{
    localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines'}));
    const docker=setup();
    docker.mockImplementation(async ({action})=>({ok:true,data:{rows:action==='machineServices'?[[serviceId,'shop_web','nginx','replicated','1/1','']]:
      action==='containers'?[[id,'shop_web.1.abc','nginx','running','Up','','','shop_web','public']]:[],
      logs:action==='readNetworks'?JSON.stringify({revision:'r',networks:[]}): action==='backupService'?JSON.stringify({path:'/backup/s.tar.gz',sha256:'a'.repeat(64),size:100}):''}}));
    fireEvent.click(await screen.findByRole('button',{name:'Máquina shop_web — Em execução'}));
    fireEvent.click(within(screen.getByRole('toolbar',{name:'Ações de shop_web'})).getByRole('button',{name:'Redes'}));
    await waitFor(()=>expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'readNetworks',spec:{name:'shop_web',networkTarget:'service'}}));
    fireEvent.click(screen.getByRole('button',{name:'Fechar'}));
    fireEvent.click(within(screen.getByRole('toolbar',{name:'Ações de shop_web'})).getByRole('button',{name:'Backup'}));
    fireEvent.change(screen.getByLabelText('Destino'),{target:{value:'remote'}});
    fireEvent.change(screen.getByLabelText('Pasta remota existente'),{target:{value:'/backup'}});
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button',{name:'Gerar backup'}));
    await screen.findByText('Backup verificado');
    expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'backupService',spec:{name:'shop_web',backupMode:'configuration',destinationType:'remote',destination:'/backup'}});
  }finally{cleanup();dlg.showModal=open;dlg.close=close;}
});

it('mantém apenas os servidores escolhidos no Docker sem consultar os outros perfis SSH', async () => {
  const dialog = HTMLDialogElement.prototype, open = dialog.showModal, close = dialog.close;
  dialog.showModal = function () { this.setAttribute('open', ''); };
  dialog.close = function () { this.removeAttribute('open'); };
  try {
    const other = { ...profile, id:'docker2', name:'Produção', host:'192.168.1.19' };
    const all = [profile, other, ...Array.from({length:10}, (_, i) => ({ ...profile, id:'ssh'+i, name:'SSH '+i, host:'192.168.1.'+(30+i) }))];
    const docker = setup(all, false);
    const add = await screen.findByRole('button', {name:'＋ Adicionar servidor Docker'});
    const selector = screen.getByLabelText('Servidor Docker') as HTMLSelectElement;
    await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
    expect(selector.disabled).toBe(true);
    expect(within(selector).getAllByRole('option')).toHaveLength(1);
    expect(docker).not.toHaveBeenCalled();
    fireEvent.click(add);
    const modal = screen.getByRole('dialog', { name:'Servidores Docker' });
    expect(within(modal).getAllByRole('checkbox')).toHaveLength(12);
    fireEvent.click(within(modal).getByRole('checkbox',{name:'Incluir Docker (host) no Docker'}));
    fireEvent.change(within(modal).getByRole('searchbox'), {target:{value:'192.168.1.19'}});
    expect(within(modal).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(within(modal).getByRole('checkbox',{name:'Incluir Produção (192.168.1.19) no Docker'}));
    fireEvent.click(within(modal).getByRole('button',{name:'Salvar lista'}));
    expect(within(selector).getAllByRole('option')).toHaveLength(3);
    expect(JSON.parse(localStorage.getItem(dockerServerCatalogKey)!)).toEqual(['ssh','docker2']);
    expect(docker).not.toHaveBeenCalled();
    fireEvent.change(selector,{target:{value:'docker2'}});
    await screen.findByText('task');
    expect(docker.mock.calls.map(([r])=>r.profileId)).toEqual(['docker2']);
    cleanup();
    const next = setup(all, false);
    await screen.findByText('task');
    expect((screen.getByLabelText('Servidor Docker') as HTMLSelectElement).value).toBe('docker2');
    expect(within(screen.getByLabelText('Servidor Docker')).getAllByRole('option')).toHaveLength(3);
    expect(next.mock.calls.map(([r])=>r.profileId)).toEqual(['docker2']);
    fireEvent.click(screen.getByRole('button',{name:'Gerenciar servidores Docker'}));
    const edit=screen.getByRole('dialog',{name:'Servidores Docker'});
    fireEvent.click(within(edit).getByRole('checkbox',{name:'Incluir Produção (192.168.1.19) no Docker'}));
    fireEvent.click(within(edit).getByRole('button',{name:'Salvar lista'}));
    expect((screen.getByLabelText('Servidor Docker') as HTMLSelectElement).value).toBe('');
    expect(screen.queryByText('task')).toBeNull();
    expect(JSON.parse(localStorage.getItem(dockerServerCatalogKey)!)).toEqual(['ssh']);
    expect(JSON.parse(localStorage.getItem('ivm.docker.workspace')!).profileId).toBe('');
    expect(next.mock.calls.map(([r])=>r.profileId)).toEqual(['docker2']);
    fireEvent.click(screen.getByRole('button',{name:'Gerenciar servidores Docker'}));
    const reopened=screen.getByRole('dialog',{name:'Servidores Docker'});
    expect((within(reopened).getByRole('checkbox',{name:'Incluir Produção (192.168.1.19) no Docker'}) as HTMLInputElement).checked).toBe(false);
    expect(within(reopened).getAllByRole('checkbox')).toHaveLength(12);
    fireEvent.click(within(reopened).getByRole('checkbox',{name:'Incluir Produção (192.168.1.19) no Docker'}));
    fireEvent.click(within(reopened).getByRole('button',{name:'Cancelar'}));
    expect(JSON.parse(localStorage.getItem(dockerServerCatalogKey)!)).toEqual(['ssh']);
  } finally {cleanup();dialog.showModal=open;dialog.close=close;}
});

it('migra apenas o último servidor Docker e os que possuem preferências de máquinas', async () => {
  const pinned = { ...profile, id:'pinned', name:'Máquinas fixadas' };
  const other = { ...profile, id:'other', name:'Servidor SSH' };
  localStorage.setItem('ivm.docker.workspace', JSON.stringify({ profileId:'ssh', page:'services' }));
  localStorage.setItem('ivm.docker.machines.v1', JSON.stringify({pinned:{pins:[{key:'container:db',name:'db',image:'postgres'}],replicas:{}}}));
  const docker=setup([profile,pinned,other,pendingProfile],false);
  await screen.findByText('shop_web');
  const options=within(screen.getByLabelText('Servidor Docker')).getAllByRole('option');
  expect(options.map(option=>(option as HTMLOptionElement).value)).toEqual(['','ssh','pinned']);
  expect(docker.mock.calls.map(([r])=>r.profileId)).toEqual(['ssh']);
  expect(JSON.parse(localStorage.getItem(dockerServerCatalogKey)!)).toEqual(['ssh','pinned']);
});

it('não reinsere servidores removidos nem conecta a perfis com chave pendente', async () => {
  localStorage.setItem(dockerServerCatalogKey, JSON.stringify(['pending','deleted']));
  localStorage.setItem('ivm.docker.workspace', JSON.stringify({profileId:'ssh',page:'services'}));
  const docker=setup([profile,pendingProfile],false);
  await screen.findByRole('option',{name:/admin@host/});
  expect(JSON.parse(localStorage.getItem(dockerServerCatalogKey)!)).toEqual(['pending']);
  expect((screen.getByLabelText('Servidor Docker') as HTMLSelectElement).value).toBe('');
  expect(docker).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Servidor Docker'),{target:{value:'pending'}});
  expect(screen.getByRole('button',{name:'Servidores SSH'})).toBeTruthy();
  expect(docker).not.toHaveBeenCalled();
});

it('abre volumes de máquinas desligadas, imagens e volumes independentes sem iniciar containers',async()=>{
  const dialog=HTMLDialogElement.prototype,open=dialog.showModal,close=dialog.close;
  dialog.showModal=function(){this.setAttribute('open','');};dialog.close=function(){this.removeAttribute('open');};
  try{
    localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'machines'}));
    const docker=setup();
    docker.mockImplementation(async ({action})=>({ok:true,data:{logs:action==='inspectContainer'?JSON.stringify([{Id:id,Mounts:[{Type:'volume',Name:'dbdata',Destination:'/data',RW:true}]}]):'',
      rows:action==='containers'?[[id,'db','postgres','exited','Exited','','','','bridge']]:action==='images'?[['postgres','latest','sha256:'+id,'100 MB','']]:action==='volumes'?[['dbdata','local','local']]:[]}}));
    const openSftp=vi.fn(async()=>({ok:false as const,error:{message:'Sessão de teste',code:'VALIDATION'}}));
    let receive:(r:DockerFilesTabRequest)=>void=()=>undefined;
    render(<DockerFilesWindow api={{subscribe:cb=>{receive=cb;return ()=>undefined;}}}/>);
    const openDockerFilesWindow=vi.fn(async(request: {profileId:string;target:DockerFilesTabRequest['target']})=>{receive({server:profile,target:request.target});return {ok:true as const,data:null};});
    window.ivm={...window.ivm,openSftp,openDockerFilesWindow} as typeof window.ivm;
    fireEvent.click(await screen.findByRole('button',{name:'＋ Adicionar existente'}));
    fireEvent.click(await screen.findByRole('button',{name:'Máquina db — Desligada'}));
    fireEvent.click(within(screen.getByRole('toolbar',{name:'Ações de db'})).getByRole('button',{name:'Arquivos'}));
    const modal=screen.getByRole('region',{name:'Arquivos de db'});
    await within(modal).findByRole('option',{name:'/data · dbdata'});
    fireEvent.change(within(modal).getByLabelText('Origem dos arquivos'),{target:{value:'mount:/data'}});
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(within(modal).getByRole('button',{name:'Abrir arquivos'}));
    await waitFor(()=>expect(openSftp).toHaveBeenCalledWith({profileId:'ssh',dockerStorage:{kind:'containerMount',id,destination:'/data',writable:false,allowPull:true}}));
    expect(openDockerFilesWindow).toHaveBeenCalledWith({profileId:'ssh',target:{id,name:'db',kind:'container',running:false}});
    fireEvent.click(screen.getByRole('button',{name:'Volumes'}));
    const volume=await screen.findByText('dbdata');
    fireEvent.contextMenu(volume.closest('tr')!);
    fireEvent.click(screen.getByRole('menuitem',{name:'Arquivos'}));
    const vm=screen.getByRole('region',{name:'Arquivos de dbdata'});
    fireEvent.click(within(vm).getByRole('checkbox',{name:'Permitir alterações no volume/pasta'}));
    fireEvent.click(within(vm).getByRole('button',{name:'Abrir arquivos'}));
    await waitFor(()=>expect(openSftp).toHaveBeenCalledWith({profileId:'ssh',dockerStorage:{kind:'volume',id:'dbdata',writable:true,allowPull:true}}));
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'Imagens'}));
    const image=await screen.findByText('postgres');
    fireEvent.contextMenu(image.closest('tr')!);
    fireEvent.click(screen.getByRole('menuitem',{name:'Arquivos'}));
    const im=screen.getByRole('region',{name:'Arquivos de postgres:latest'});
    fireEvent.click(within(im).getByRole('button',{name:'Abrir arquivos'}));
    await waitFor(()=>expect(openSftp).toHaveBeenCalledWith({profileId:'ssh',dockerStorage:{kind:'image',id:'sha256:'+id}}));
    expect(docker.mock.calls.some(([r])=>r.action==='start')).toBe(false);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(screen.getByRole('tab',{name:/dbdata/}));
    expect(screen.getByRole('region',{name:'Arquivos de dbdata'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Fechar aba dbdata'}));
    await waitFor(()=>expect(screen.getAllByRole('tab')).toHaveLength(2));
  }finally{cleanup();dialog.showModal=open;dialog.close=close;}
});

it('mantém imagem e volume em sessões independentes, preservando a pasta e fechando somente a aba solicitada', async()=>{
  let receive:(r:DockerFilesTabRequest)=>void=()=>undefined;
  const api={subscribe:(cb:(r:DockerFilesTabRequest)=>void)=>{receive=cb;return ()=>undefined;}};
  const file=(name:string,path:string,kind:'file'|'directory')=>({name,path,kind,size:0,permissions:'755',modifiedAt:null});
  const closeSftp=vi.fn(async(_id:string)=>({ok:true as const,data:null}));
  const listSftp=vi.fn(async({sessionId,path}:{sessionId:string;path:string})=>({ok:true as const,data:
    sessionId==='vol'?path==='/'?[file('config','/config','directory')]:[file('settings.txt','/config/settings.txt','file')]:
      [file('image.txt','/image.txt','file')]}));
  const openSftp=vi.fn(async(req:SftpOpenRequest)=>({ok:true as const,data:{
    id:req.dockerStorage?.kind==='volume'?'vol':'img',currentPath:'/',server:'Docker',readOnly:true}}));
  const editor=vi.fn(async()=>({ok:true as const,data:{fileName:'settings.txt',opened:true,editor:true}}));
  window.ivm={...original,openSftp,listSftp,closeSftp,openSftpFile:editor,
    onSftpProgress:()=>()=>undefined,onSftpDragError:()=>()=>undefined,onSftpDragDone:()=>()=>undefined} as typeof window.ivm;
  vi.spyOn(window,'confirm').mockReturnValue(true);
  render(<DockerFilesWindow api={api}/>);
  receive({server:profile,target:{id:'data',name:'Data',kind:'volume'}});
  fireEvent.click(await screen.findByRole('button',{name:'Abrir arquivos'}));
  const tree=await screen.findByRole('complementary',{name:'Pastas e arquivos'});
  const folder=await within(tree).findByRole('button',{name:'config'});
  fireEvent.keyDown(folder,{key:'ArrowRight'});
  const settings=await within(tree).findByRole('button',{name:'settings.txt'}) as HTMLButtonElement;
  await waitFor(()=>expect(settings.disabled).toBe(false));
  fireEvent.click(settings);
  await waitFor(()=>expect(editor).toHaveBeenCalledWith({sessionId:'vol',path:'/config/settings.txt'}));
  receive({server:profile,target:{id:'sha256:'+id,name:'Image',kind:'image'}});
  await screen.findByRole('tab',{name:/Image/});
  fireEvent.click(screen.getByRole('button',{name:'Abrir arquivos'}));
  await within(await screen.findByRole('complementary',{name:'Pastas e arquivos'})).findByRole('button',{name:'image.txt'});
  expect(closeSftp).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab',{name:/Data/}));
  expect(within(screen.getByRole('complementary',{name:'Pastas e arquivos'})).getByRole('button',{name:'settings.txt'})).toBeTruthy();
  expect(openSftp).toHaveBeenCalledTimes(2);
  await waitFor(()=>expect((screen.getByRole('button',{name:'Abrir arquivos'}) as HTMLButtonElement).disabled).toBe(false));
  const strip=screen.getByRole('tablist',{name:'Origens Docker abertas'});
  Object.defineProperty(strip,'scrollWidth',{value:400});Object.defineProperty(strip,'clientWidth',{value:100});
  fireEvent.wheel(strip,{deltaY:60});expect(strip.scrollLeft).toBe(60);
  fireEvent(screen.getByRole('tab',{name:/Image/}),new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}));
  await waitFor(()=>expect(closeSftp).toHaveBeenCalledWith('img'));
  expect(closeSftp).not.toHaveBeenCalledWith('vol');
  expect(screen.getAllByRole('tab')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:'Ocultar navegação lateral'}));
  expect(screen.queryByRole('complementary',{name:'Pastas e arquivos'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Mostrar navegação lateral'}));
  expect(screen.getByRole('complementary',{name:'Pastas e arquivos'})).toBeTruthy();
});

it('mostra imediatamente a aba e permite abrir outra enquanto a conexão Docker continua pendente', async()=>{
  let receive:(r:DockerFilesTabRequest)=>void=()=>undefined;
  const docker = vi.fn(()=>new Promise<never>(()=>undefined));
  const openSftp = vi.fn(()=>new Promise<never>(()=>undefined));
  window.ivm={...original,docker,openSftp} as typeof window.ivm;
  render(<DockerFilesWindow api={{subscribe:cb=>{receive=cb;return ()=>undefined;}}}/>);
  expect(screen.getByRole('status').textContent).toContain('Abrindo origem');
  receive({server:profile,target:{id,name:'Servidor lento',kind:'container',running:true}});
  const tab=await screen.findByRole('tab',{name:/Servidor lento/});
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText(/Consultando montagens/)).toBeTruthy();
  expect(await screen.findByText(/Abrindo arquivos no Docker/)).toBeTruthy();
  expect(openSftp).toHaveBeenCalledTimes(1);
  expect(docker).toHaveBeenCalledTimes(1);
  receive({server:profile,target:{id:'dados',name:'Dados',kind:'volume'}});
  const other=await screen.findByRole('tab',{name:/Dados/});
  expect(other.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('button',{name:'Abrir arquivos'})).toBeTruthy();
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  fireEvent.click(tab);
  expect(screen.getByText(/Abrindo arquivos no Docker/)).toBeTruthy();
});

it('abre a edição da rede diretamente e conecta o membro selecionado',async()=>{
  const dlg=HTMLDialogElement.prototype,open=dlg.showModal,close=dlg.close;
  dlg.showModal=function(){this.setAttribute('open','');};dlg.close=function(){this.removeAttribute('open');};
  try {
    localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'networks'}));
    const net='f'.repeat(64),docker=setup();
    let attached=false;
    docker.mockImplementation(async ({action})=>{
      if(action==='connectNetwork')attached=true;
      return {ok:true,data:{rows:action==='networks'?[['private','bridge','local',net]]:[],logs:action==='readNetworkMembers'?JSON.stringify({name:'private',driver:'bridge',scope:'local',attachable:false,subnets:[],members:[{id,name:'db',kind:'container',allowed:true,attached,revision:'r'}]}):''}};
    });
    fireEvent.click(await screen.findByRole('button',{name:'Editar'}));
    const dialog=await screen.findByRole('dialog',{name:'Editar rede private'});
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(await within(dialog).findByRole('button',{name:'Conectar'}));
    await within(dialog).findByRole('button',{name:'Desconectar'});
    expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:net,action:'readNetworkMembers'});
    expect(docker).toHaveBeenCalledWith({profileId:'ssh',id,action:'connectNetwork',spec:{name:'db',networkTarget:'container',networkId:net,revision:'r'}});
    expect(screen.getByRole('button',{name:'Redes'}).getAttribute('aria-pressed')).toBe('true');
  }finally{cleanup();dlg.showModal=open;dlg.close=close;}
});

it('inicia serviços de uma stack sem alterar serviços globais ou de outra stack',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'stacks'}));
  const docker=setup();
  docker.mockImplementation(async ({action})=>({ok:true,data:{logs:'',rows:action==='stacks'?[['shop','2']]:action==='stackServices'?[
    [serviceId,'shop_web','nginx','replicated','0/0',''],['c'.repeat(25),'shop_agent','alpine','global','1/1','']]:[]}}));
  vi.spyOn(window,'confirm').mockReturnValue(true);
  fireEvent.click(await screen.findByRole('button',{name:'Iniciar'}));
  await waitFor(()=>expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'servicePower',spec:{name:'shop_web',power:'start',expectedReplicas:0,desiredReplicas:1}}));
  expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:'shop',action:'stackServices'});
  expect(docker.mock.calls.filter(([r])=>r.action==='servicePower')).toHaveLength(1);
});

it('usa o ID completo do serviço para iniciar e acessar montagens quando não há tarefa local',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'services'}));
  const docker=setup();
  const openDockerFilesWindow=vi.fn(async()=>({ok:true as const,data:null}));
  window.ivm={...window.ivm,openDockerFilesWindow};
  docker.mockImplementation(async ({action})=>({ok:true,data:{logs:'',rows:action==='services'?[[serviceId,'shop_web','nginx','replicated','0/0','']]:[]}}));
  vi.spyOn(window,'confirm').mockReturnValue(true);
  fireEvent.click(await screen.findByRole('button',{name:'Iniciar'}));
  await waitFor(()=>expect(docker).toHaveBeenCalledWith({profileId:'ssh',id:serviceId,action:'servicePower',spec:{name:'shop_web',power:'start',expectedReplicas:0,desiredReplicas:1}}));
  await waitFor(()=>expect((screen.getByRole('button',{name:'Arquivos'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Arquivos'}));
  await waitFor(()=>expect(openDockerFilesWindow).toHaveBeenCalledWith({profileId:'ssh',target:{id:serviceId,name:'shop_web',kind:'service'}}));
});

it('navega e seleciona linhas Docker com as setas e Home',async()=>{
  localStorage.setItem('ivm.docker.workspace',JSON.stringify({profileId:'ssh',page:'containers'}));
  setup();
  const first=(await screen.findByText('local')).closest('tr')!;
  const second=screen.getByText('task').closest('tr')!;
  fireEvent.click(first);
  fireEvent.keyDown(first,{key:'ArrowDown'});
  expect(second.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second,{key:'Home'});
  expect(first.getAttribute('aria-selected')).toBe('true');
});
