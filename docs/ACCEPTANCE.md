# ACCEPTANCE.md — Critérios de aceitação e testes

## Regras gerais
- Nenhum teste automatizado deve depender de credenciais ou servidores reais.
- Adaptadores devem ter testes unitários com respostas simuladas e testes de integração em laboratório.
- Operação não suportada deve retornar estado explícito, não sucesso falso.
- Cada função de interface deve estar ligada a uma operação real ou identificada como indisponível.

## Etapa 1 — Fundação

Evidência: ver `docs/REPORT_ETAPA1.md` (verificação a partir de instalação limpa em 2026-12-13).

- [x] Monorepo instala com um único comando documentado (`pnpm install`).
- [ ] Aplicativo desktop abre sem erro e sem exigir privilégios administrativos. *Parcial:* abriu sem erro em Linux/Xvfb (Electron 45, `pnpm --filter @ivm/desktop smoke`), mas a execução foi como root com `--no-sandbox`; **falta validar no Windows com usuário comum.**
- [x] Electron usa `contextIsolation`, `nodeIntegration: false`, `sandbox` e preload tipado (testes + smoke: o renderer não enxerga `require` nem `process`).
- [x] Serviço local não escuta em interfaces externas (não abre porta; só IPC. Teste estático varre `apps/service`).
- [x] SQLite cria e migra banco de forma repetível (testes de migração, inclusive rollback de migração com erro).
- [ ] Segredos são armazenados no cofre do sistema; testes provam que não aparecem no banco nem nos logs. *Parcial:* os testes provam que o segredo não aparece no SQLite (incl. WAL), na auditoria nem nos logs e que o arquivo do cofre só contém texto cifrado, usando uma cifra de teste. **Falta validar o `safeStorage` real no Windows (DPAPI).**
- [x] UI inicial apresenta navegação, dashboard vazio e tela de conexões (testes de interface + capturas em `docs/screenshots/`).
- [x] Testes, lint e typecheck passam (71 testes; ESLint sem erros; `tsc` em 7 pacotes).

## Etapa 2 — ESXi 6.5

Evidência: `docs/REPORT_ETAPA2.md`. **Todos os testes usam um ESXi FALSO** (`providers/esxi/src/testing/fake-esxi.ts`); nada foi executado contra um ESXi real. Por isso os itens abaixo ficam **abertos** até validação no laboratório.

- [ ] Conexão direta a host ESXi 6.5 sem vCenter. *Implementada (VIM/SOAP em /sdk, host único); falta validar em ESXi 6.5 real.*
- [x] Certificado é validado ou fingerprint é confirmado por conexão (pin SHA-256 conferido antes de enviar credenciais; testes e varredura estática).
- [x] Versão/API é detectada (`apiVersion`; só "6.5" conta como testada; outras = "Versão não testada").
- [ ] Inventário lista VMs com IDs estáveis, nomes e estado. *Passa no fake; falta ESXi real.*
- [x] Dados ausentes/permissões insuficientes são identificados sem travar a UI (falha de uma conexão vira erro no nó; propriedades ausentes ficam ausentes).
- [ ] Liga/desliga/reinicia somente quando permitido e conforme matriz. *Bloqueios (somente leitura, confirmação) testados; execução real pendente.*
- [ ] Snapshots listados/criados/revertidos/excluídos somente após validação em laboratório. *Implementados e testados no fake; ESXi real pendente.*
- [x] Sessão expirada é renovada ou apresenta erro claro (relogin único, testado).
- [ ] Console WebMKS testado em ESXi 6.5 ou indicado como não suportado. *Indicado como não suportado (Etapa 5); VMRC externo não implementado.*

## Etapa 3 — Workstation 17
- [ ] Detecta instalação, versão e sistema operacional.
- [ ] Detecta `vmrest` e autentica sem gravar credenciais em texto puro.
- [ ] Lista VMs e estados.
- [ ] `vmrun` só é usado para operações permitidas e com timeout.
- [ ] Comandos com espaço, aspas ou caracteres especiais no caminho são tratados corretamente.
- [ ] Console abre a VM no Workstation local.
- [ ] Falha do serviço vmrest não congela a aplicação.

## Etapa 4 — Proxmox VE
- [ ] Autentica por token e respeita ACL.
- [ ] Lista nós, VMs QEMU e containers LXC diferenciadamente.
- [ ] Consulta estado, recursos e tarefas.
- [ ] Liga/desliga/reinicia respeitando permissões.
- [ ] Snapshot de QEMU validado conforme storage e versão.
- [ ] Console noVNC abre com ticket WebSocket temporário.
- [ ] Container LXC não é tratado como VM QEMU.

## Etapa 5 — Terminal SSH
- [ ] Perfil novo sem nome manual recebe o IP/hostname como nome; mudar o host atualiza o nome enquanto ele permanecer automático.
- [ ] Nome personalizado permanece estável quando o host é alterado.
- [ ] Lista lateral permite filtrar por nome, endereço e usuário e diferencia chave confirmada de chave pendente.
- [ ] Duplo clique e ação Conectar abrem a sessão correspondente; várias sessões permanecem em abas independentes.
- [ ] Cadastro rápido pré-preenche o host, sem ignorar usuário, autenticação ou confirmação da chave.
- [ ] Compilação e testes de UI passam no Ubuntu 24; conexão real e interação de terminal são validadas em servidor SSH de laboratório.
- [ ] Biblioteca de credenciais permite criar, listar, editar e excluir credenciais; nenhum segredo aparece no renderer, banco, auditoria ou logs; atualizar somente o rótulo mantém senha/passphrase existentes.
- [ ] Credenciais podem ser associadas a novos/atualizados perfis SSH sem enviar o segredo pelo IPC; remover uma credencial da biblioteca não invalida perfis já criados.
- [ ] Ação SFTP na árvore lateral abre uma sessão protegida pela mesma confirmação SHA-256 da chave do host usada no terminal SSH.
- [ ] SFTP lista metadados, navega em diretórios, ordena colunas, filtra itens, mostra/oculta arquivos ocultos, seleciona múltiplos arquivos e apresenta menu de contexto.
- [ ] SFTP cria diretórios, renomeia, exclui arquivos e diretórios vazios, copia caminhos, envia múltiplos arquivos e baixa um ou vários arquivos para uma pasta local.
- [ ] Conflitos de nomes são apresentados por diálogo nativo e a seleção local não precisa ser refeita após confirmar substituição; lotes são pré-validados antes da primeira transferência.
- [ ] Interrupção de upload/download não deixa arquivo parcial com nome definitivo; teste de laboratório confirma comportamento no Windows e em Linux.
- [ ] Sessões SFTP são isoladas por renderer, limitadas e encerradas ao fechar a aba ou o aplicativo.
- [ ] Validar em servidores reais: permissões insuficientes, links simbólicos, pastas não vazias, arquivos grandes, nomes Unicode, espaços e permissões de escrita/leitura.

## Segurança e robustez
- [ ] Logs não contêm senhas, tokens, cookies, tickets nem cabeçalhos de autorização.
- [ ] Ações destrutivas exigem confirmação e mostram o recurso correto.
- [ ] Erros TLS são tratados por conexão, sem desligar validação global.
- [ ] Destinos de rede são validados.
- [ ] Timeouts e cancelamentos não deixam processos filhos órfãos.
- [ ] Operações repetidas não causam execução duplicada não intencional.
- [ ] UI diferencia falha de rede, autenticação, permissão, incompatibilidade e recurso não suportado.

## Relatório obrigatório por etapa

Claude deve registrar: ambiente usado, versão de cada dependência, comandos executados, testes aprovados/reprovados, limitações conhecidas e arquivos alterados. Não marcar caixas sem evidência.
