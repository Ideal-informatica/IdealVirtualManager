import type { CapabilityName, CapabilityState, ConnectionStatus, PowerState, WorkloadKind } from '@ivm/core';

export const STATUS_LABELS: Record<ConnectionStatus, string> = {
  connecting: 'Conectando',
  connected: 'Conectado',
  disconnected: 'Desconectado',
  error: 'Erro',
  permission_denied: 'Permissão insuficiente',
  certificate_pending: 'Certificado pendente',
  version_untested: 'Versão não testada',
};

export const POWER_LABELS: Record<PowerState, string> = {
  on: 'Ligada', off: 'Desligada', suspended: 'Suspensa', unknown: 'Indisponível',
};

export const KIND_LABELS: Record<WorkloadKind, string> = {
  'vm-qemu': 'VM QEMU', 'vm-vmware': 'VM VMware', 'container-lxc': 'Container LXC',
};

export const CAPABILITY_LABELS: Record<CapabilityName, string> = {
  inventory: 'Inventário', powerOn: 'Ligar', shutdownGuest: 'Desligar (convidado)', powerOffForced: 'Desligar forçado',
  reboot: 'Reiniciar', suspend: 'Suspender', snapshotList: 'Listar snapshots', snapshotCreate: 'Criar snapshot',
  snapshotRevert: 'Reverter snapshot', snapshotDelete: 'Excluir snapshot', console: 'Console', editVm: 'Editar configurações',
};

export function capabilityText(state: CapabilityState): string {
  switch (state.status) {
    case 'supported': return 'Disponível';
    case 'not_implemented': return 'Ainda não implementado';
    case 'unsupported': return `Não suportado nesta plataforma/versão: ${state.reason}`;
    case 'version_limited': return `Indisponível nesta versão: ${state.reason}`;
    case 'permission_required': return `Requer permissão: ${state.reason}`;
  }
}

export const FAMILY_LABELS: Record<string, string> = {
  windowsGuest: 'Microsoft Windows', linuxGuest: 'Linux', darwinGuestFamily: 'Apple macOS', solarisGuest: 'Solaris',
  netwareGuest: 'Novell NetWare', otherGuestFamily: 'Outro', unknown: 'Atual (fora da lista do host)',
};
export const SHARES_LABELS = { low: 'Baixo', normal: 'Normal', high: 'Alto', custom: 'Personalizado' } as const;
