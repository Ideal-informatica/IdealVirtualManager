# SECURITY.md — Requisitos de segurança

## Modelo de ameaça

O programa controla máquinas virtuais e hosts que podem conter serviços de produção. Uma falha de autenticação, exposição de ticket ou execução indevida de comando pode causar indisponibilidade ou perda de dados.

## Credenciais
- Guardar segredos usando `safeStorage` do Electron ou cofre do sistema operacional apropriado.
- SQLite guarda somente referência ao segredo, nunca a senha/token em claro.
- Não registrar senha, token, cookie, ticket, chave privada ou cabeçalhos de autorização.
- Não incluir segredos em `.env` versionado, exemplos reais, screenshots ou relatórios.
- Permitir rotação/revogação de credenciais.

## TLS e certificados
- HTTPS obrigatório para APIs remotas.
- Não desativar verificação de certificado globalmente.
- Para certificado autofirmado, mostrar fingerprint SHA-256 e exigir confirmação explícita por conexão.
- Guardar somente a decisão/fingerprint; repetir a verificação em mudanças de certificado.

## Rede
- Serviço local vinculado a loopback por padrão.
- Workstation `vmrest` não deve ser publicado na Internet.
- Para uso remoto, preferir VPN e/ou agente com TLS mútuo, identidade própria e rotação de credenciais.
- Restringir destinos de conexão e bloquear protocolos inesperados para reduzir risco de SSRF.

## Execução de comandos
- `vmrun` deve ser chamado com `spawn` e argumentos separados.
- Nunca usar `shell: true` com parâmetros que contenham entrada do usuário.
- Validar caminho do executável e da VM, limitar comandos aceitos, definir timeout e matar processos travados.
- Não executar scripts enviados pelo guest ou pelo host remoto.

## Ações destrutivas
- Requerer diálogo com plataforma, host, nome/ID da VM e impacto.
- Exigir confirmação adicional para apagar VM/snapshot, reset, desligamento forçado e alterações críticas.
- Disponibilizar modo somente leitura para novas conexões.
- Registrar auditoria, sem segredos.

## Permissões
- Proxmox: API token dedicado com papel mínimo por caminho.
- ESXi: conta dedicada com privilégios mínimos necessários.
- Workstation: executar o aplicativo com privilégios do usuário, sem exigir administrador por padrão.

## Dados locais
- Banco com permissões restritas ao usuário local.
- Backups do banco não devem conter segredos em claro.
- Proteger atualização automática e dependências; usar lockfile e revisão de vulnerabilidades.

## SSH e SFTP
- Guardar senhas, chaves privadas e passphrases somente no cofre cifrado pelo armazenamento seguro do sistema operacional; se o backend seguro não estiver disponível, recusar a gravação em vez de armazenar texto puro.
- A biblioteca de credenciais retorna ao renderer apenas identificador, rótulo, usuário e tipo de autenticação. O segredo é resolvido no processo principal; perfis criados a partir da biblioteca recebem sua própria cópia cifrada.
- Confirmar a fingerprint SHA-256 da chave do host antes de autenticar por SSH ou SFTP. Mudança de fingerprint deve interromper a conexão e exigir nova conferência explícita.
- Manter canais SFTP e caminhos locais no processo principal. O renderer envia apenas comandos tipados e caminhos remotos; seleção de arquivos locais e destino de download usam diálogos nativos.
- Validar nomes de arquivo sem separadores, limitar o número de itens por lote, pré-validar conflitos e exigir confirmação explícita antes de sobrescrever.
- Transferir para nome temporário e renomear somente após concluir a cópia; limpar temporários em caso de falha. Não registrar senha, chave, passphrase nem conteúdo de arquivo nos logs.
- Isolar cada sessão SFTP pelo renderer que a abriu, limitar sessões simultâneas e fechar o canal ao encerrar a aba/aplicativo.
