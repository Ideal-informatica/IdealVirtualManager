import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DockerRequest, SshProfileDTO } from '@ivm/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { DockerView } from './views/DockerView';

const original = window.ivm;
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.ivm = original; });
const id = 'a'.repeat(64);
const serviceId = 'b'.repeat(25);
const profile: SshProfileDTO = { id: 'ssh', name: 'Docker', username: 'admin', host: 'host', port: 22,
  authType: 'key', hasSecret: true, hasPassphrase: false, hostKeyStatus: 'trusted', createdAt: '', updatedAt: '' };
function setup() {
  const docker = vi.fn(async ({ action }: DockerRequest) => ({
    ok: true as const, data: { logs: action === 'create' ? '{}' : 'stdout', rows: action === 'services'
      ? [[serviceId,'shop_web','nginx','replicated','1/1','']]
      : [[id,'local','php','running','Up','','site',''], ['c'.repeat(64),'task','nginx','running','Up','','','shop_web']] },
  }));
  window.ivm = { ...original, docker, listSshProfiles: async () => ({ ok: true, data: [profile, { ...profile, id: 'pending', hostKeyStatus: 'pending' }] }) };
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
