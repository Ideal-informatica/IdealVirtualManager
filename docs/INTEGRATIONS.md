# INTEGRATIONS.md — Matriz e notas de integração

## VMware ESXi 6.5

### Interface de gerenciamento
- Endpoint esperado: `https://HOST/sdk`.
- API: vSphere Web Services API (VIM/SOAP), compatível com host ESXi sem vCenter para as operações suportadas diretamente.
- Implementar login, sessão, `ServiceInstance`, descoberta de inventário e consulta de propriedades.
- Consultar `AboutInfo.apiVersion`/informações equivalentes e construir matriz de capacidades por versão.
- Usar chamadas de energia e snapshots apenas se existirem na API da versão detectada.
- Considerar permissões VMware e falhas de sessão expirada.

### Console
- Investigar `VirtualMachine.AcquireTicket` com tipo `webmks` e o VMware HTML Console SDK.
- O tipo `webmks` existe desde vSphere API 6.0; ainda assim, é obrigatório testar ESXi 6.5 com os navegadores e SDK atuais.
- Ticket é temporário. Não persistir nem registrar em log.
- Manter opção de abrir VMware Remote Console (VMRC) por mecanismo oficial compatível, se instalado.
- Se console web falhar por incompatibilidade, exibir diagnóstico e não tentar converter arbitrariamente o protocolo em VNC padrão.

## VMware Workstation Pro 17

### Interface de gerenciamento
- Detectar binários/serviços do Workstation em Windows e Linux, conforme escopo do host.
- Usar `vmrest` (REST API) quando instalado e ativo. Consultar a API exposta pela versão e não presumir todos os endpoints.
- A API oficial inclui operações para inventário de VMs, configuração, estado de energia, NICs, IPs e redes, conforme versão.
- Usar `vmrun` como complemento documentado para ações específicas, como operações de snapshot quando a API REST instalada não as expuser.
- Executar processos com lista permitida, argumentos separados, timeout, captura de stderr e validação de caminho `.vmx`.

### Console
- Para Workstation local, abrir o `.vmx` pela aplicação Workstation instalada.
- A interface deve informar que isso abre uma janela externa/local; não fingir que é um console noVNC.
- Para gerenciamento remoto futuro, instalar um agente no host Workstation e proteger o canal com autenticação forte e TLS.

## Proxmox VE

### Interface de gerenciamento
- Endpoint base: `https://HOST:8006/api2/json`.
- Preferir API token com privilégios mínimos e escopo restrito; permitir validação TLS por fingerprint.
- Descobrir nós, recursos, VMs QEMU, containers LXC, storage, rede e tarefas conforme ACL.
- Diferenciar o modelo de VM QEMU do modelo de container LXC.
- Consultar a versão do PVE e verificar a disponibilidade de recursos por versão.

### Console
- Para QEMU, implementar o fluxo oficial de ticket/proxy WebSocket e o cliente noVNC.
- Para LXC, usar console de terminal apropriado, quando a API e privilégios permitirem; não mostrar console VNC de QEMU em containers.
- Não guardar ticket, cookie PVE ou token nos logs.

## Matriz inicial de funcionalidades

| Recurso | ESXi 6.5 | Workstation 17 | Proxmox VE |
|---|---|---|---|
| Listar VMs | API VIM | vmrest / vmrun | API REST |
| Consultar energia | API VIM | vmrest / vmrun | API REST |
| Ligar/desligar | API VIM | vmrest / vmrun | API REST |
| Snapshot | API VIM | verificar vmrest; vmrun complementar | API REST |
| Console embutido | WebMKS, sujeito a teste | Não presumir | noVNC para QEMU |
| Console externo/local | VMRC, se compatível | VMware Workstation local | Interface web oficial como fallback |
| Criar/editar VM | fase posterior | fase posterior | fase posterior |

A matriz é inicial. O resultado real deve ser calculado por versão, permissões e ambiente conectado.
