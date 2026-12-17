# Ideal Virtual Manager

Projeto de aplicativo desktop para administrar VMware ESXi 6.5, VMware Workstation Pro 17 e Proxmox VE em uma interface unificada.

## Preparação

O pacote inicial contém um script PowerShell que cria a estrutura de pastas e copia a documentação para o diretório do projeto. Ele não instala hipervisores, não altera servidores e não executa operações neles.

No Windows, abra PowerShell e execute:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\criar_ideal_virtual_manager.ps1 -Destination "$HOME\Projetos\IdealVirtualManager"
```

Para iniciar o Claude Code automaticamente (o comando `claude` precisa estar instalado e no PATH):

```powershell
.\criar_ideal_virtual_manager.ps1 -Destination "$HOME\Projetos\IdealVirtualManager" -LaunchClaude
```

Se os documentos já existirem, o script os preservará. Para substituir explicitamente os documentos-modelo:

```powershell
.\criar_ideal_virtual_manager.ps1 -Destination "$HOME\Projetos\IdealVirtualManager" -OverwriteDocs
```

Depois, abra o projeto no Claude Code e envie o conteúdo de `docs/PROMPT_INICIAL.md`. As regras permanentes estão em `CLAUDE.md`.

## Início rápido (código)

```
pnpm install
pnpm verify   # typecheck + lint + testes
pnpm dev      # abre o aplicativo
```

Estado atual: **Etapa 1 (fundação) concluída com dados simulados**. Veja `docs/REPORT_ETAPA1.md` (evidências e limitações) e `docs/DECISIONS.md`.

## Documentação

- `CLAUDE.md`: instruções permanentes para o Claude Code.
- `docs/PRODUCT.md`: escopo funcional e requisitos do produto.
- `docs/ARCHITECTURE.md`: arquitetura, módulos e decisões técnicas.
- `docs/INTEGRATIONS.md`: estratégia técnica por hipervisor.
- `docs/SECURITY.md`: segurança, credenciais e ações destrutivas.
- `docs/ACCEPTANCE.md`: critérios verificáveis de aceitação.
- `docs/PROMPT_INICIAL.md`: primeira solicitação a enviar ao Claude.
- `docs/DECISIONS.md`: decisões técnicas da Etapa 1.
- `docs/REPORT_ETAPA1.md`: relatório obrigatório da Etapa 1.

## Limites importantes

- ESXi 6.5 será conectado diretamente ao host pela API vSphere Web Services, sem obrigatoriedade de vCenter.
- Workstation é um hipervisor de desktop. Para gerenciar um Workstation remoto será necessário um conector instalado no computador hospedeiro.
- O console do Proxmox usa um mecanismo diferente do console VMware.
- Gerenciar plataformas diferentes não implica migração automática de VMs entre elas.
- Compatibilidade real de console e operações deve ser validada contra as versões instaladas em laboratório antes do uso em produção.

## SSH e arquivos remotos

A revisão 0.6.2 acrescenta uma biblioteca de credenciais SSH reutilizáveis e um gerenciador de arquivos SFTP integrado à árvore de servidores. O SFTP oferece navegação por diretórios, listagem detalhada, seleção múltipla, ordenação, filtro, operações de arquivo e transferência individual/em lote. As credenciais são mantidas no cofre seguro do sistema operacional; a interface nunca recebe o conteúdo de senhas ou chaves privadas.

Para aplicar a revisão sobre uma instalação de desenvolvimento existente, use `apply-ssh-sftp-v0.6.2-patch.sh` incluído no pacote de patch. O script cria backup dos arquivos substituídos antes de aplicar a atualização.
