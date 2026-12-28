# Ideal Virtual Manager (IVM)

**Última versão publicada: 0.7.10** · **Em desenvolvimento: 0.7.16** · Desenvolvido por **Ideal Informática**

O Ideal Virtual Manager centraliza a administração de ambientes de virtualização, containers e servidores remotos em um único aplicativo desktop.

[Baixar a versão mais recente](https://github.com/Ideal-informatica/IdealVirtualManager/releases/latest) · [Histórico de versões](https://github.com/Ideal-informatica/IdealVirtualManager/releases) · [Relatar um problema](https://github.com/Ideal-informatica/IdealVirtualManager/issues)

## Plataformas

| Plataforma | Integração | Estado |
|---|---|---|
| **VMware ESXi** | API nativa do host (vSphere Web Services), sem exigir vCenter | Implementada; foco no ESXi 6.5 |
| **Docker** | SSH, Docker Engine, Docker Compose e Swarm | Implementada |
| **Proxmox VE** | QEMU e LXC | Planejada; ambiente de demonstração, sem integração nativa completa |
| **Servidores Linux** | SSH e SFTP | Implementada |

O projeto está em desenvolvimento ativo. A disponibilidade de cada ação depende da versão, permissões e estado do servidor. Dados simulados são identificados como tais.

## Funcionalidades

### VMware ESXi

- Inventário de hosts e VMs, ordenação alfanumérica, busca e filtros de energia.
- Ícones de estado, espaço provisionado e utilizado, IP, memória configurada e DNS informado pelo convidado.
- Painel de contagem de VMs e monitoramento de CPU, RAM, armazenamento e uptime.
- Controle de energia, snapshots, edição de hardware, redes, discos e renomeação.
- Console remoto integrado ou em janela de sessões com abas independentes, opção de destacar por VM, tela cheia, encodings sem perdas, compatibilidade BGR/RGB por servidor e clipboard de texto nativo em hosts que disponibilizam as mensagens RFB correspondentes, sem digitação simulada nem envio de Enter/Tab.
- Clipboard bidirecional integrado por **VMware Tools / Guest Operations** (experimental, quando o RFB não oferece clipboard): conecte pela barra do console com a conta da sessão gráfica da VM. Windows/Windows Server com desktop usam a API de clipboard do Windows; Linux gráfico requer uma sessão X11/Wayland acessível ao VMware Tools e xclip, xsel ou wl-clipboard. Senha apenas na memória da sessão; texto via transferência temporária autenticada e TLS com pin, sem digitação simulada, sem cliente externo e sem polling de clipboard. Limite de 1 MiB de texto. Em servidores sem desktop, use o terminal SSH integrado, pois não existe clipboard gráfico na TTY. Compatibilidade real depende da versão dos Tools, permissões e sessão do convidado.
- Explorador de datastores em janelas independentes, com capacidade, espaço livre, previsão de provisionamento e transferências.
- Importação OVA/OVF pela API nativa do ESXi, registro de VMX/VMDK local ou no datastore, histórico de arquivos, progresso, velocidade em MB/s, previsão de conclusão e cancelamento.
- Painel inferior de tarefas nativas do ESXi, incluindo operações iniciadas por outros clientes.
- Remover VM do inventário mantendo os arquivos ou excluir definitivamente do disco, com confirmação reforçada e VM desligada.

O importador OVA/OVF usa o fluxo nativo CreateImportSpec, ImportVApp e NFC. A restauração VMX requer uma pasta de backup completa e não sobrescreve arquivos existentes. Pacotes com múltiplas VMs, dependências externas ou links não são suportados. A renomeação do inventário não movimenta a pasta da VM. Revise redes, discos e compatibilidade antes de ligar uma VM importada.

### Docker, Compose e Swarm

- Catálogo independente de servidores Docker, com último servidor e aba ativa memorizados.
- Inventário de containers, serviços, stacks, imagens, volumes e redes.
- Criação, edição, controle de estado, logs, inspeção e ações por menu de contexto conforme a plataforma.
- Visualização simplificada de máquinas (containers), com opção de fixar máquinas desligadas.
- Administração de stacks e serviços Swarm, com restauração do número de réplicas lembrado quando aplicável.
- Gerenciamento dos membros das redes: conectar ou desconectar containers e serviços compatíveis.
- Explorador de arquivos em janela independente, com abas para containers, imagens e volumes.
- Acesso a arquivos de containers desligados em modo leitura e a volumes locais conforme as permissões.
- Backups de containers parados, configurações de serviços Swarm e dados locais suportados, com verificação de integridade e opção de destino local ou remoto.

Imagens e sistemas de arquivos offline são somente leitura. A gravação em volumes/bind mounts locais requer autorização. Operações administrativas Swarm exigem um manager; backups completos de dados Swarm têm restrições ao nó local e ao estado do serviço. O backup Linux é um arquivo de dados, não uma imagem de disco. Backups podem conter segredos e não são criptografados; a restauração é manual e deve ser testada em ambiente isolado.

### SSH e SFTP

- Perfis de servidores, autenticação por senha ou chave e credenciais reutilizáveis protegidas pelo sistema.
- Verificação da fingerprint SSH antes da autenticação.
- Sessões em abas independentes, terminal com realce de sintaxe e monitoramento remoto.
- Gerenciador de arquivos integrado ao terminal e visualização em tela completa.
- Upload, download, seleção múltipla, movimentação por arrastar e soltar, arquivos ocultos, prévias e ícones por tipo.
- Editor de arquivos em janela própria, com múltiplas abas e realce de sintaxe.
- Navegação por teclado, rolagem das abas, fechamento pelo botão central e memória de posição e tamanho das janelas.

## Instalação no Windows

Na página de [Releases](https://github.com/Ideal-informatica/IdealVirtualManager/releases), escolha o pacote da versão desejada:

| Arquivo | Finalidade |
|---|---|
| `IVM-Instalador-Windows-x64-v<VERSÃO>.exe` | Instalação completa |
| `IVM-Windows-x64-v<VERSÃO>.zip` | Aplicativo portátil |
| `IVM-atualizacao-app-v<VERSÃO>.zip` | Atualização de instalação existente |
| `IVM-app.asar.unpacked-v<VERSÃO>.zip` | Módulos nativos separados |
| `SHA256SUMS-v<VERSÃO>.txt` | Verificação de integridade |

Os releases históricos podem disponibilizar apenas os arquivos que foi possível gerar e validar; o código-fonte permanece disponível pelas tags.

Para atualizar uma instalação, feche o programa, faça backup de `resources/app.asar` e substitua-o pelo arquivo contido no ZIP de atualização. Preserve a pasta `resources/app.asar.unpacked`. Caso a versão exija dependências nativas diferentes, utilize o instalador completo ou o portátil correspondente.

## Desenvolvimento

### Requisitos

- Git.
- Node.js 24 LTS compatível com o projeto.
- pnpm na versão declarada no `package.json` (atualmente 12.29.0).

### Clonar e executar

```bash
git clone --branch feat/ssh-monitor-0.6.3.16 https://github.com/Ideal-informatica/IdealVirtualManager.git
cd IdealVirtualManager

npm install -g "$(node -p "require('./package.json').packageManager")"
pnpm install --frozen-lockfile
pnpm dev
```

A branch de trabalho colaborativo é `feat/ssh-monitor-0.6.3.16`. Para trabalhar diretamente nela:

```bash
git switch feat/ssh-monitor-0.6.3.16
git pull --ff-only origin feat/ssh-monitor-0.6.3.16
pnpm install --frozen-lockfile
```

### Verificar, compilar e empacotar

```bash
pnpm verify
pnpm build
```

Para gerar somente o ZIP de atualização Windows, contendo `app.asar`:

```bash
bash scripts/package-asar.sh
```

Para gerar os pacotes completos no Linux, com Wine ou Docker disponível:

```bash
bash scripts/build-windows-local.sh --local
```

O empacotamento completo valida os testes, gera o instalador, o portátil, a atualização, os módulos nativos e os hashes SHA-256. A versão é lida automaticamente de `apps/desktop/package.json`, mesma fonte utilizada pela interface. Os arquivos completos são salvos em `~/ivm-local-assets/v<VERSÃO>/`. O ZIP de atualização isolado é salvo na raiz do projeto. A compilação requer as dependências nativas Windows x64 incluídas no pacote do projeto.

## Estrutura do projeto

| Diretório | Responsabilidade |
|---|---|
| `apps/desktop` | Aplicativo desktop e interface |
| `apps/service` | Serviços e orquestração |
| `packages/core` | Contratos, capacidades e modelos |
| `packages/database` | Banco de dados local |
| `packages/security` | Cofre e proteção de credenciais |
| `packages/shared` | Contratos compartilhados |
| `packages/ssh` | SSH, SFTP e operações Docker |
| `packages/providers` | Adaptadores das plataformas |
| `docs` | Documentação técnica |
| `scripts` | Empacotamento e ferramentas |

## Segurança

- Credenciais protegidas pelo armazenamento seguro do sistema operacional.
- Verificação de certificados e fingerprints antes das conexões.
- Separação entre interface e operações privilegiadas.
- Ações destrutivas exigem confirmação explícita.
- Senhas, chaves, tokens e tickets não devem ser gravados em logs.
- Teste operações destrutivas e restaurações em laboratório antes de usar em produção.

## Contribuir

Crie uma branch de funcionalidade ou correção, preserve as funcionalidades existentes e adicione testes. Antes de enviar um Pull Request, execute `pnpm verify` e `pnpm build`. Não inclua credenciais, dados locais ou artefatos de distribuição nos commits.

- [Requisitos do produto](docs/PRODUCT.md)
- [Arquitetura](docs/ARCHITECTURE.md)
- [Integrações](docs/INTEGRATIONS.md)
- [Segurança](docs/SECURITY.md)
- [Critérios de aceitação](docs/ACCEPTANCE.md)
- [Decisões técnicas](docs/DECISIONS.md)
- [Histórico de alterações (CHANGELOG)](CHANGELOG.md)
- [Releases e downloads](https://github.com/Ideal-informatica/IdealVirtualManager/releases)

---

Desenvolvido por **Ideal Informática** · [GitHub](https://github.com/Ideal-informatica) · [Telegram](https://t.me/idealinformatica)
