# Ideal Virtual Manager

**Versão de desenvolvimento:** 0.7.10  

### Novidades 0.7.10

- Inventário de VMs com ícones de energia, armazenamento provisionado/comprometido, IP, memória configurada e DNS informado pelo convidado.
- Painel com totais clicáveis, filtros de estado e plataformas configuradas; contagem Docker pelo catálogo dedicado.
- Ações compactas com ícones e edição em tema escuro; menu nativo oculto.
- ESXi: remover do inventário sem excluir arquivos ou excluir do disco pela API nativa, com confirmação reforçada e VM desligada.
- Console remoto em janela independente por VM, com posição/tamanho persistidos e acesso restrito à própria VM.
- Mantido o mecanismo de importação OVA/OVF e a medição de transferência da versão anterior.

### Novidades 0.7.9

- Transferências ESXi: envio (PC → ESXi) e recebimento (ESXi → PC) identificados separadamente, velocidade em MB/s medida por segundo, percentual, volume transferido e previsão de tempo restante. Sem estimativa quando não há velocidade ou tamanho conhecido. Os indicadores medem o payload da operação, não todo o tráfego da rede.
- Mantido o fluxo nativo de importação, autenticação, NFC e cancelamento da 0.7.8; monitoramento sem requisições adicionais ao host.

### Novidades 0.7.8

- OVF/OVA: restaura a sequência SOAP original de importação utilizada desde 0.7.1: consultas de inventário sequenciais, CreateImportSpec, ImportVApp, RetrieveProperties da sessão NFC e envio pelos URLs fornecidos pelo ESXi.
- Cada implantação utiliza uma sessão nativa exclusiva durante a operação, sem compartilhar o cookie da sessão com as consultas automáticas de inventário, métricas e TaskManager. A sessão é encerrada quando a operação termina. Referências NFC não são reutilizadas após expiração da sessão.
- O descritor OVF original é utilizado por padrão. A omissão de unidades CD/DVD com ISO é somente uma opção explícita. Mantidos o cancelamento, o buffer de transferência, o histórico e a correção fileOwner.
- A espera apresenta a etapa real de preparação, sem inventar percentual de transferência; o progresso de tarefas continua disponível pelo TaskManager.

### Novidades 0.7.7

- Importação OVF/OVA: tentativa de aperfeiçoar a leitura da sessão NFC com RetrievePropertiesEx (retirada em 0.7.8 em favor da consulta original RetrieveProperties).
- Enquanto o ESXi confirma o estado de inicialização, a importação aguarda a decisão do host ou cancelamento do usuário, sem abortar automaticamente após 120 segundos. Estados ausentes/inválidos não são tratados como uma espera normal.
- Importação sem confirmação redundante do navegador: o botão Importar/Implantar do formulário é a confirmação explícita; validações e permissões continuam ativas.

### Novidades 0.7.6

- OVA/OVF: o próprio ESXi valida o destino por `CreateImportSpec`, `ImportVApp` e pelo estado da sessão NFC; não há mais uma verificação paralela de pasta por HTTP ou busca de datastore. Erros reais de nome duplicado/arquivo existente são apresentados sem enviar discos.
- A restauração VMX continua usando a criação nativa de diretório, sem sobrescrever backups. A importação OVA/OVF não apaga, renomeia nem envia arquivos diretamente a pastas preexistentes; usa exclusivamente a sessão de importação fornecida pelo ESXi.

### Novidades 0.7.5

- OVA/OVF: tentativa de otimização da consulta prévia de destino (substituída pela validação nativa em 0.7.6).
- ESXi: painel inferior recolhível de tarefas nativas (TaskManager), sincronizado com operações de outros clientes, com estado, usuário, progresso e horários do próprio servidor.

### Novidades 0.7.4

- ESXi: relógio de atividade com segundos e consultas leves de CPU/RAM a cada segundo enquanto a aba Informações está aberta.
- Importação: fases de preparação e espera NFC com tempo decorrido; seleção de datastore sem recalcular a previsão de provisionamento.
- Validação de conflitos de pasta antes da importação; a renomeação do inventário não movimenta arquivos de VMs registradas.
- Histórico local das operações do IVM e registro de fases das importações.

**Desenvolvedor:** Ideal Informática  
**Repositório:** https://github.com/Ideal-informatica/IdealVirtualManager

O **Ideal Virtual Manager (IVM)** é um aplicativo desktop para centralizar tarefas de administração de ambientes de virtualização e servidores em uma interface única. O projeto utiliza Electron, React e TypeScript em um monorepo gerenciado por pnpm.

> O IVM está em desenvolvimento ativo. O nível de implementação e validação varia por plataforma e funcionalidade. Consulte os critérios de aceitação e relatórios técnicos antes de utilizar recursos em produção.

## Recursos

### Virtualização

O projeto tem como plataformas-alvo:

- **VMware ESXi 6.5:** integração direta com o host pela API vSphere Web Services, sem exigir vCenter.
- **Docker:** gerenciamento remoto pelo SSH, incluindo containers, Compose e Swarm.
- **Proxmox VE:** integração por API REST, com distinção entre máquinas QEMU e containers LXC.

A disponibilidade de cada operação depende da plataforma, versão, permissões e estado do ambiente. A interface deve informar operações não suportadas ou ainda não implementadas em vez de simular sucesso.

A versão exibida na barra de título e em Sobre é lida de `apps/desktop/package.json` (formato A.B.C). As capacidades de cada servidor são consultadas em **Conexões → Capacidades**, na linha da conexão.

### Datastores ESXi e implantação de máquinas
- Em **Virtualização → servidor ESXi → Datastores**, ou pelo botão direito no servidor, escolha o armazenamento e abra seu explorador em uma janela independente. Cada armazenamento tem sua própria janela, que pode ficar aberta enquanto se utiliza o inventário; veja capacidade, espaço livre e projeção de provisionamento (uso atual mais crescimento potencial das VMs informado pelo ESXi), crie pastas, envie e baixe arquivos com progresso. Não há exclusão, renomeação ou substituição automática de arquivos nesta versão.
- **Importar OVA** (no cabeçalho do servidor ESXi): selecione o VMX de um backup completo, desligado, com seus VMDK e descritores relativos na mesma pasta; o IVM envia os arquivos para uma nova pasta e registra a máquina. Um VMDK isolado sem VMX não constitui uma máquina completa. Selecione OVF (com arquivos associados na mesma pasta) ou OVA (TAR USTAR de uma única VM) para importação via CreateImportSpec/ImportVApp/NFC, escolhendo nome, datastore, provisionamento e redes. O importador preserva a referência NFC de sessão do HostAgent e aceita os endpoints HTTPS `/ha-nfc/` e `/nfc/` no host com certificado confirmado.
- **Importar OVA** abre um diálogo de histórico com opção de selecionar outro arquivo: reutilize até 20 arquivos locais selecionados, com pasta inicial memorizada; o histórico não contém cópias dos backups. Cada nova implantação exige nome, destino e configuração. A opção de ignorar mídias ISO omite CD/DVD com ISO apenas da configuração gerada, sem editar o backup original.
- **Transferências**: streaming com buffer de 1 MiB, taxa de envio em MB/s e Mbit/s, previsão de tempo restante e cancelamento por janela da importação antes da finalização. A sessão NFC é abortada no ESXi; em caso de falha na confirmação, confira o datastore e tarefas.
- **Informações**: primeira aba do servidor ESXi, com versão, build, CPU, RAM, uptime, armazenamento e contagem das VMs; os dados são consultados no host. **Renomear** está no menu de contexto e na página da VM, sem mover arquivos.
- **Implantar selecionado**: registre um VMX existente diretamente no datastore (sem copiar/mover) ou importe OVF/OVA armazenado nele. Para OVA remoto, a preparação usa uma cópia temporária no PC; requer espaço suficiente. O backup de origem não é removido. A máquina permanece desligada após implantação.
- Usa a sessão SOAP e certificado fixado do ESXi direto (HostAgent). Não requer SSH nem OVF Tool. Conexões somente leitura permitem apenas consulta e download. O ESXi valida compatibilidade de hardware, discos e permissões; revise as redes e dispositivos antes de ligar. Se o envio de uma pasta VMX falhar, os arquivos parciais ficam preservados para inspeção manual. OVF/OVA com múltiplas VMs, links, PAX ou dependências externas não são suportados. Não há validação da assinatura do manifesto OVF nesta versão.

### Docker

- Inventário de containers, serviços Swarm, stacks, imagens, volumes e redes; criação e gerenciamento conforme as permissões do servidor.
- **Catálogo de servidores Docker independente:** em Adicionar/Gerenciar servidores Docker, marque somente as conexões SSH que administram Docker. A seleção é lembrada localmente, sem duplicar chaves ou senhas e sem alterar/excluir perfis SSH. Em uma atualização, o último servidor usado e perfis com máquinas fixadas ou réplicas memorizadas são preservados; os demais precisam ser adicionados explicitamente. A conexão só ocorre quando um servidor confiável é selecionado.
- Aba **Máquinas virtuais**: cada máquina representa um container Docker, não um hipervisor. Inventário simplificado com nomes e estados, painel da máquina selecionada, abas por nome, seleção múltipla, menu de contexto e ações individuais; a tabela técnica permanece na aba Containers. Por padrão, o inventário mostra apenas máquinas em execução e fixadas. Use **Adicionar existente** para incluir uma máquina desligada e **Fixar na lista** para mantê-la; as preferências são independentes por perfil SSH e os nomes persistem após recriações. O último servidor conectado e a aba ativa são lembrados; a reconexão exige chave SSH confiável.
- Serviços Swarm são agrupados pelo nome, não pelas tarefas antigas. Em um nó manager, a energia atua sobre as réplicas do serviço (parar = escalar para zero, iniciar = restaurar o número anterior, ou 1 se desconhecido; reiniciar = atualização forçada). O modo global não permite parar/iniciar por escala; o reinício é suportado. Arquivos são acessados nas réplicas locais, com escolha explícita quando há várias. Os controles administrativos exigem um manager. O inventário é atualizado em segundo plano a cada seis segundos quando nenhum diálogo/operação está ativo.
- Stacks e Serviços Swarm possuem ações de iniciar, parar e reiniciar. As ações de stack consultam seus serviços pelo rótulo exato, preservam a configuração e ignoram serviços que já estão no estado desejado ou não suportam a operação. Os IDs de serviço são completos, inclusive ao acessar arquivos e montagens.
- Backup Swarm: configuração do serviço e redes pode ser arquivada com o serviço ativo; o modo com imagem e dados exige Swarm de nó único, serviço replicado escalado para zero, tarefas encerradas, imagem presente localmente e volumes/binds locais suportados. Não inclui segredos/configs em si, camadas efêmeras das tarefas, YAML original da stack ou dados de outros nós. Os arquivos gerados são verificados e a restauração é manual.
- Arquivos internos: navegação, upload, download, edição de texto, criação de diretórios e movimentação em containers em execução que disponham de `/bin/sh` e utilitários básicos (incluindo `stat`, `ln`, `mv` e `sha256sum`). Acesso usa o Docker local do servidor SSH, sem publicar sua API.
- **Janela de arquivos Docker:** abertura imediata da janela nativa e página dedicada, sem carregar o console noVNC, terminal SSH ou o restante da interface principal. As conexões remotas continuam assíncronas, com indicação de carregamento. Independente da janela principal, com abas por origem/servidor, árvore lateral de pastas e arquivos, largura ajustável e opção de ocultar a navegação. Abra outros volumes, imagens e containers em Arquivos; cada aba conserva sua sessão e pasta até ser fechada. O botão + abre outra aba da origem atual. A posição e o tamanho da janela são restaurados.
- **Arquivos Docker:** em máquinas e containers, escolha o sistema de arquivos em execução, a leitura do sistema de arquivos via `docker cp` (inclusive desligado) ou uma montagem persistente. Nas abas Imagens e Volumes, use Arquivos. Imagens e sistema de arquivos offline são somente leitura; volumes locais e bind mounts de diretórios permitem leitura e, após autorização explícita, gravação. Para montagens, o IVM executa uma imagem auxiliar Alpine fixada por digest, isolada e removida ao término de cada comando; o download da imagem auxiliar requer confirmação. O recurso original não é iniciado. Em Swarm, os volumes devem existir no nó conectado; mounts remotos de outros nós, plugins de volume e tmpfs não são acessados. Listagens de grandes sistemas de arquivos offline podem demorar; links simbólicos não são percorridos em montagens auxiliares.
- Gestão de redes: na aba Redes, Editar abre os membros da rede escolhida para conectar/desconectar containers e serviços compatíveis. Driver, sub-rede e gateway são definidos na criação; não há recriação automática. Alterações manuais de projetos Compose podem ser substituídas pela próxima implantação; tarefas Swarm devem ser gerenciadas pelo serviço.
- Backup de container parado: arquivo `.tar.gz` com imagem Docker (incluindo a camada gravável), configuração, redes, manifesto e arquivos de volumes locais e bind mounts suportados. Containers que compartilham esses dados devem estar parados. Volumes de plugins/remotos, tmpfs e tarefas Swarm não são suportados por essa operação.
- Backup de servidor Linux: cópia de arquivos nos sistemas de arquivos locais suportados, incluindo dados persistentes do Docker. Exige root, Docker parado, serviços de escrita interrompidos e espaço livre. Não é imagem integral de disco nem snapshot do hipervisor; partições, bootloader, sistemas voláteis e montagens remotas não estão incluídos.
- Destinos: pasta remota ou arquivo escolhido no computador local. O backup é validado como tar e tem SHA-256 calculado; a transferência local confere o hash e o tamanho antes de publicar o arquivo. O pacote não é criptografado e pode conter segredos. Em caso de falha de transferência, a cópia remota fica preservada.

Para restaurar um backup de container, extraia-o com segurança em um diretório separado, carregue a imagem com `docker load -i image.tar` e recrie a configuração, as redes e os volumes conforme o manifesto e os metadados. Os arquivos `mount-*.tar` devem ser restaurados nos respectivos volumes/bind mounts com permissões adequadas. Não há restauração automática nesta versão. Valide a recuperação em um ambiente isolado antes de utilizar backups em produção.

### SSH e SFTP

- Perfis SSH salvos, autenticação por senha ou chave privada e biblioteca local de credenciais.
- Verificação e confirmação da fingerprint SHA-256 da chave do host antes da autenticação.
- Terminais SSH em abas independentes, preservando sessões ao alternar entre servidores.
- Gerenciador SFTP integrado ao workspace SSH e também disponível em uma visualização completa.
- Navegação por diretórios, caminho remoto editável, breadcrumb, filtro, ordenação, seleção múltipla e arquivos ocultos.
- Criação de pastas, renomeação, exclusão com confirmação, upload, download e cópia de caminhos.
- Arraste com o mouse: soltar em outra pasta remota move arquivos ou diretórios no servidor; arrastar para fora da janela inicia a cópia nativa para o computador.
- Arraste de pastas remotas com conteúdo recursivo e suporte à seleção múltipla.
- Ícones SVG gráficos por tipo de arquivo, visualização em lista ou miniaturas, prévias de imagens, colunas redimensionáveis e ajuste do tamanho dos itens.
- A árvore lateral de arquivos ao lado do terminal utiliza o mesmo mecanismo de arraste e os mesmos ícones.
- Navegação por teclado: setas, Home/End e PageUp/PageDown em listas de arquivos e inventário Docker; Enter abre o item, e esquerda/Backspace retorna à pasta anterior (na árvore, esquerda/direita recolhe/expande). Tab percorre os controles. As abas SSH, do editor e de arquivos Docker aceitam rolagem da roda do mouse quando excedem a largura e fechamento com o botão central. No editor, alterações não salvas continuam protegidas por confirmação.

As operações SSH/SFTP e os caminhos locais permanecem no processo principal do Electron. A interface recebe metadados e resultados, não senhas ou chaves privadas.

## Arquitetura

| Diretório | Responsabilidade |
|---|---|
| `apps/desktop` | Aplicativo Electron, preload e interface React |
| `apps/service` | Serviços e orquestração local |
| `packages/core` | Contratos, modelos, capacidades e erros |
| `packages/database` | SQLite e migrações |
| `packages/security` | Cofre, proteção de segredos e segurança |
| `packages/shared` | Tipos, contratos IPC e DTOs compartilhados |
| `packages/ssh` | Conexões e operações SSH/SFTP |
| `packages/providers` | Adaptadores específicos de hipervisores |
| `docs` | Requisitos, arquitetura, segurança e critérios de aceitação |
| `scripts` | Rotinas de empacotamento |

### Segurança

- Electron com `contextIsolation`, preload tipado e `nodeIntegration` desativado.
- Segredos protegidos pelo armazenamento seguro do sistema operacional via Electron `safeStorage`; quando o backend seguro não está disponível, a gravação deve ser recusada.
- Fingerprint SSH conferida antes da autenticação.
- Ações destrutivas devem exigir confirmação explícita.
- Não registrar senhas, chaves privadas, tokens, tickets ou conteúdo sensível nos logs.

## Desenvolvimento

### Requisitos

- Git.
- Node.js compatível com as dependências do projeto.
- pnpm 12.29.0 (versão declarada em `package.json`).

### Clonar a branch de desenvolvimento

A branch de desenvolvimento colaborativo atual é `feat/ssh-monitor-0.6.3.16`:

```bash
git clone --branch feat/ssh-monitor-0.6.3.16 --single-branch \
  https://github.com/Ideal-informatica/IdealVirtualManager.git

cd IdealVirtualManager
pnpm install
```

Para atualizar uma cópia existente:

```bash
git switch feat/ssh-monitor-0.6.3.16
git pull --ff-only origin feat/ssh-monitor-0.6.3.16
pnpm install
```

### Comandos principais

```bash
# Verificação completa: TypeScript, ESLint e testes Vitest
pnpm verify

# Executar o aplicativo em desenvolvimento
pnpm dev

# Gerar o build do Desktop
pnpm --filter @ivm/desktop build

# Gerar o ZIP de atualização que contém somente app.asar
bash scripts/package-asar.sh /caminho/IVM-atualizacao-app.zip
```

O empacotador de atualização exige que o build esteja concluído e que o ambiente tenha o binário `better-sqlite3` para Windows x64. O arquivo ZIP gerado contém somente `app.asar`; a instalação existente deve manter `resources/app.asar.unpacked`, que contém o módulo nativo necessário.

## Fluxo de contribuição

1. Trabalhe em uma branch de funcionalidade ou correção; não faça alterações diretamente na `main`.
2. Preserve as funcionalidades existentes e inclua testes para as mudanças.
3. Execute `pnpm verify` e `pnpm --filter @ivm/desktop build`.
4. Registre as alterações em commits com mensagens objetivas.
5. Envie a branch ao GitHub e abra um Pull Request para revisão antes de integrar à `main`.

Não publique artefatos de build ou arquivos de dados locais como parte de commits de código-fonte, salvo quando a distribuição exigir explicitamente esses arquivos.

## Documentação técnica

- [Produto e requisitos](docs/PRODUCT.md)
- [Arquitetura](docs/ARCHITECTURE.md)
- [Integrações](docs/INTEGRATIONS.md)
- [Segurança](docs/SECURITY.md)
- [Critérios de aceitação e testes](docs/ACCEPTANCE.md)
- [Decisões técnicas](docs/DECISIONS.md)
- [Relatório da Etapa 1](docs/REPORT_ETAPA1.md)
- [Relatório da Etapa 2](docs/REPORT_ETAPA2.md)
- [Instruções para agentes de desenvolvimento](CLAUDE.md)

## Releases

Os instaladores, pacotes portáteis e arquivos de atualização publicados ficam na página de [Releases do GitHub](https://github.com/Ideal-informatica/IdealVirtualManager/releases).

Para atualizar uma instalação existente, utilize o ZIP de atualização correspondente à versão publicada. Esse ZIP contém somente `app.asar`; feche o aplicativo, faça backup do arquivo atual, substitua `resources/app.asar` e preserve `resources/app.asar.unpacked`.


### Identidade dos processos no Windows

O ZIP de atualização contém somente `app.asar` e não altera os recursos de versão do executável Windows. Se o Gerenciador de Tarefas ainda mostrar Electron, feche todos os processos do IVM e use o instalador ou portátil completo gerado por `bash scripts/build-windows-local.sh --local`. O empacotador define o nome, a descrição e o ícone do executável. O perfil do usuário é preservado pela instalação normal.

Para conferir os metadados do executável no Windows, use `.\scripts\verify-windows-identity.ps1 -Executable "C:\caminho\Ideal Virtual Manager.exe"`. Acrescente `-CheckRunning` com o aplicativo aberto para verificar os processos que utilizam esse executável.

---

Desenvolvido pela **Ideal Informática**.
