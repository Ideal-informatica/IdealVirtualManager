# Ideal Virtual Manager

**Versão atual:** 0.6.3.15  
**Desenvolvedor:** Ideal Informática  
**Repositório:** https://github.com/Ideal-informatica/IdealVirtualManager

O **Ideal Virtual Manager (IVM)** é um aplicativo desktop para centralizar tarefas de administração de ambientes de virtualização e servidores em uma interface única. O projeto utiliza Electron, React e TypeScript em um monorepo gerenciado por pnpm.

> O IVM está em desenvolvimento ativo. O nível de implementação e validação varia por plataforma e funcionalidade. Consulte os critérios de aceitação e relatórios técnicos antes de utilizar recursos em produção.

## Recursos

### Virtualização

O projeto tem como plataformas-alvo:

- **VMware ESXi 6.5:** integração direta com o host pela API vSphere Web Services, sem exigir vCenter.
- **VMware Workstation Pro 17:** gerenciamento local no computador em que o Workstation está instalado; gerenciamento remoto depende de um conector próprio.
- **Proxmox VE:** integração por API REST, com distinção entre máquinas QEMU e containers LXC.

A disponibilidade de cada operação depende da plataforma, versão, permissões e estado do ambiente. A interface deve informar operações não suportadas ou ainda não implementadas em vez de simular sucesso.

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
