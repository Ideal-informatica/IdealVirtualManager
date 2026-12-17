# PRODUCT.md — Requisitos do produto

## Visão

O Ideal Virtual Manager (IVM) é um aplicativo desktop para consolidar o gerenciamento de ambientes de virtualização usados pela Ideal Informática. O usuário deve conseguir cadastrar vários servidores, visualizar o inventário e realizar operações sem precisar abrir um cliente diferente para cada plataforma.

## Plataformas e prioridade

1. VMware ESXi 6.5 — prioridade máxima; conexão direta com host standalone.
2. VMware Workstation Pro 17 — prioridade máxima; gestão local no computador onde o Workstation está instalado.
3. Proxmox VE — integração planejada desde a arquitetura; implementação após as duas integrações VMware básicas.

A versão exata do Proxmox será detectada e registrada. Não presumir que todos os recursos são iguais entre releases.

## Perfis de uso

- Administrador: cadastra conexões e credenciais, define permissões e executa operações autorizadas.
- Operador: consulta inventário, abre consoles e executa operações autorizadas.
- Leitor: consulta dashboards, inventário e métricas sem alterar estado.

A primeira versão pode ter apenas o perfil administrador local, mas os contratos devem permitir evolução para perfis distintos.

## Funcionalidades essenciais

### Conexões
- Adicionar, editar, testar, ativar/desativar e remover conexão.
- Identificar plataforma, endereço, porta, versão e estado da conexão.
- Suportar múltiplas conexões simultâneas.
- Permitir certificado TLS próprio ou certificado autofirmado com validação por impressão digital e aceite explícito por conexão.

### Inventário
- Árvore de navegação por conexão, host/nó e máquina virtual/container.
- Busca por nome, ID, estado, host e endereço IP conhecido.
- Atualização manual e atualização periódica configurável.
- Separar VMs QEMU, containers LXC e VMs VMware na interface.

### Dashboard
- Estado de cada conexão.
- Quantidade de VMs ligadas, desligadas, suspensas e indisponíveis, quando a API fornecer esses estados.
- CPU, memória e armazenamento usados/livres, com timestamp e fonte da métrica.
- Não calcular ou estimar métricas ausentes sem identificá-las como estimativas.

### Operações de máquina virtual
- Consultar estado e detalhes.
- Iniciar, desligar normalmente, desligar forçado, reiniciar e suspender apenas quando suportado.
- Exibir progresso, tarefa, retorno e falhas.
- Exigir confirmação explícita para reset, power-off forçado e exclusão.
- Desligamento normal do guest depende de VMware Tools, QEMU Guest Agent ou mecanismo equivalente.

### Snapshots
- Listar, criar, reverter e excluir quando suportado pela plataforma e pela versão.
- Exibir nome, descrição e data.
- Informar que snapshot não substitui backup.
- Confirmar reversão e exclusão antes de executar.

### Console
- Console embutido noVNC para Proxmox QEMU quando o fluxo de API permitir.
- Console VMware WebMKS embutido somente se o SDK e o navegador forem compatíveis com ESXi 6.5.
- VMRC externo como fallback para ESXi quando disponível.
- VMware Workstation local: abrir a máquina pela aplicação Workstation instalada.
- Mostrar claramente quando o console não puder ser aberto.

### Terminal SSH e sessões salvas
- Cadastrar perfis SSH por senha ou chave privada, mantendo os segredos no cofre local.
- Sugerir automaticamente o nome do perfil a partir do endereço IP ou hostname informado; permitir personalização manual.
- Apresentar sessões salvas em uma árvore lateral compacta, com filtro por nome, host/IP e usuário.
- Permitir iniciar o cadastro a partir de um campo de conexão rápida, selecionar uma sessão e conectar por duplo clique ou ação explícita.
- Exibir o estado de confiança da chave do host e a quantidade de terminais abertos por servidor.
- Manter terminais em abas independentes; fechar uma aba não deve encerrar as demais.
- Manter uma biblioteca local de credenciais reutilizáveis (usuário + senha ou chave privada + passphrase), cifrada com o armazenamento seguro do sistema operacional; nunca listar nem devolver segredos ao renderer.
- Permitir associar uma credencial salva a vários perfis SSH; os perfis guardam uma cópia própria cifrada para que a remoção do item da biblioteca não interrompa perfis já cadastrados.
- Abrir o gerenciador SFTP diretamente pela ação do servidor na árvore lateral e manter cada conexão de arquivos em uma aba independente.
- O gerenciador SFTP deve oferecer navegação por diretórios/breadcrumb, caminho remoto editável, tabela detalhada (tipo, tamanho, data e permissões), ordenação, filtro, itens ocultos, seleção múltipla, menu de contexto, criação de pastas, upload/download individual e em lote, renomeação, exclusão com confirmação e cópia de caminhos.
- Confirmar substituições em diálogo nativo, pré-validar conflitos antes de transferir lotes e usar arquivos temporários durante upload/download para evitar deixar arquivos parciais com o nome definitivo.
- Manter toda operação SSH/SFTP e todos os segredos no processo principal; o renderer recebe somente metadados e resultados de operação. Cada sessão SFTP pertence ao renderer que a abriu e é limitada a oito sessões simultâneas.

## Fora do primeiro MVP

- Migração ao vivo entre ESXi, Workstation e Proxmox.
- Backup corporativo completo, replicação e recuperação de desastre.
- Administração de clusters VMware/vCenter avançada.
- Alterações de firmware, BIOS, passthrough PCI/USB e configuração avançada de rede/armazenamento.
- Acesso remoto ao desktop do guest por RDP/VNC/SSH; o console de hipervisor é diferente disso.

## Princípios de UX

- Interface em português do Brasil.
- Layout desktop com navegação lateral, barra superior, painel de detalhes e console em janela/aba.
- Ações disponíveis dependem da capacidade real do adaptador.
- Estados visíveis: conectando, conectado, desconectado, erro, permissão insuficiente, certificado pendente e versão não testada.
- Mensagens de erro devem dizer o que falhou, onde falhou e qual ação segura o operador pode tentar.
- Não apresentar botão funcional quando a operação for apenas simulada.

## Identidade visual

Marca: Ideal Informática. Paleta de referência: branco, azul, verde e preto. Estilo técnico, limpo e profissional. Não reproduzir marcas, ícones proprietários ou identidade visual oficial da VMware ou da Proxmox.
