# CLAUDE.md — Ideal Virtual Manager

## 0. ESTADO ATUAL — LER PRIMEIRO (atualizar a cada entrega; evita reler o resto)

**Versão do aplicativo 0.6.3.6 — correção da verificação da chave SSH e empacotamento com controle de versão.** O workspace SSH/SFTP integrado da versão 0.6.3.5 permanece. Foi restaurada a função `verify(profile, then)`, usada antes de abrir terminal/SFTP com chave do host pendente e pela ação manual “Verificar chave”; ela consulta a fingerprint SHA-256 e abre a confirmação explícita antes de confiar. O script `scripts/package-asar.sh` gera `IVM-atualizacao-app.asar.zip` com `VERSAO.json`, `VERSAO.txt`, `SHA256SUMS.txt` e `LEIA-ME-ATUALIZACAO.txt` na raiz do ZIP; `package.json` e `VERSAO.json` também ficam dentro de `app.asar`. O manifesto externo registra versão, horário UTC e SHA-256 do ASAR e do módulo SQLite Windows x64. **Pendente:** executar `pnpm verify`, `pnpm build` e o empacotador real no Ubuntu 24; conferir o conteúdo de `IVM-atualizacao-app.asar.zip` e testar a atualização no Windows.

Dono: Ismael (Ideal Informática), Windows, pt-BR. Quer o modo **nativo** do vSphere Client (API VIM/SOAP em `/sdk`), nunca o Host Client web.

### Regras do dono (valem sempre)
1. **Só ESXi por enquanto.** Workstation e Proxmox ficam CONGELADOS (continuam simulados) até TODAS as funções do ESXi estarem prontas e testadas por ele. Não trabalhar nelas antes.
2. **Modificar apenas os arquivos necessários.** Não abrir/ler arquivos que não serão alterados: usar o mapa abaixo, editar por trecho (python/str_replace) e deixar `typecheck`/testes apontarem erros. Não reler docs/CLAUDE.md inteiros.
3. **Entrega enxuta:** só `app.asar` (não regerar o programa inteiro) + zip do fonte quando o CLAUDE.md/código mudar. Manter este bloco atualizado.
4. **UI (pedido do dono):** a tela principal mostra SÓ o selecionado — clicar no servidor da árvore = lista de VMs; clicar numa VM = página só dela (botão voltar). Na árvore a SETA recolhe e o NOME navega (nunca recolher ao clicar no nome). Botão direito em servidor e VM. Edição parecida com o vSphere Client: escolher por clique, com opções vindas do servidor, não digitar.
5. **UMA função por vez (pedido do dono, URGENTE):** implementar UMA coisa → `pnpm build` → `bash scripts/package-asar.sh` → entregar o `app.asar` → PARAR e esperar o dono testar e dizer o próximo passo. Não emendar várias funções.
6. **Economia de tokens (regra rígida):** não rodar ensaios E2E, capturas de tela nem testes extras sem o dono pedir; no máximo `pnpm verify` UMA vez antes de empacotar. Não abrir/ler arquivos fora do mapa; editar por trecho (python/str_replace) e deixar typecheck/testes apontarem. Nada de reler docs/CLAUDE.md inteiros (só o bloco §0).
7. **Atualizar este bloco §0 a CADA execução** (versão, o que foi feito, o que falta, próximo passo).
8. **Sem servidores simulados/fakes novos:** o dono tem servidores reais (ESXi, Ubuntu Server) para testar. Implementar, empacotar e deixar ele testar.

### Mapa (pnpm workspace `@ivm/*`; pacotes exportam TS-fonte) — onde mexer em cada coisa
- Nova operação ESXi: `core` (`provider.ts` contrato, `capabilities.ts`, `entities.ts`) → `providers/esxi/src/esxi-provider.ts` (+`vim-client.ts` se precisar de chamada nova) → `providers/mock` (stub) → `shared/src/index.ts` (canal IPC, DTO, `IvmApi`) → `apps/service/src/{validation,service}.ts` → `apps/desktop/src/main/ipc.ts` + `preload/index.ts` → UI. Opções por clique = `getVmEditOptions` (QueryConfigOption do EnvironmentBrowser; se falhar, limites padrão e `fromServer:false`).
- Testes: ESXi falso em `providers/esxi/src/testing/fake-esxi.ts` (adicionar a operação lá); provedor `esxi.test.ts`; serviço `service-esxi.test.ts`; UI `renderer/App.test.tsx` (mockApi precisa dos métodos novos).
- SSH/SFTP: `packages/ssh/src/index.ts` (ssh2, fingerprint SHA-256, terminal, SFTP e streams temporários) · `apps/service/src/ssh-service.ts` (perfis, cofre e credenciais reutilizáveis) · `apps/desktop/src/main/ssh-hub.ts` e `sftp-hub.ts` (sessões isoladas por renderer) · `apps/desktop/src/main/ipc.ts` + `preload/index.ts` (IPC fechado e diálogos nativos) · `renderer/views/SshView.tsx` (lista de servidores, workspace, alternância Servidores/SFTP-Terminal, abas, logs e seleção de credenciais apenas no formulário) · `renderer/views/SftpFileManager.tsx` (lista/tabela remota, navegação por diretórios, duplo clique e drag/drop bidirecional) + `renderer/styles.css`. O fluxo atual não usa `SftpSidebarTree.tsx`. Abas do topo em `App.tsx` (`view==='ssh'`, SshView sempre montada).
- Dispositivos/console: `providers/esxi/src/devices.ts` (monta `deviceChange`), `console.ts` (WebSocket WebMKS com pin), `apps/desktop/src/main/console-hub.ts` (sessões + filtro RFB somente leitura) · `renderer/views/ConsoleView.tsx` (noVNC + clipboard) · `EditVmDialog.tsx` (Add…/Remove).
- UI atual: `App.tsx` (rotas dashboard/connections/inventory/server/vm, menu de contexto) · `Sidebar.tsx` (árvore: seta recolhe, nome navega) · `vmActions.tsx` (hook `useVmActions`: ações de energia, confirmações, menu de VM, diálogos — ponto único) · `views/InventoryView.tsx` (lista global ou de um servidor) · `views/VmDetailPanel.tsx` (`VmPage`: só a VM; Resumo/Hardware) · `views/EditVmDialog.tsx` (Hardware: lista de dispositivos + Memória com régua/unidade e CPUs soquetes×núcleos; Options: nome, SO família/versão, anotações, hot-add; Resources: shares/reserva/limite) · `views/SnapshotsDialog.tsx` · `views/ConnectionsView.tsx` (certificado) · `components.tsx` (`ConfirmDialog`, `ContextMenu`).
- Segurança TLS: `security/src/{cert-probe,pinned-connect}.ts` são os ÚNICOS com `rejectUnauthorized:false` (teste estático garante; pin conferido antes de qualquer byte).
- Regras de operação: conexão nasce somente leitura; no serviço tudo exceto "Ligar" exige `confirmed:true`; forçar desligamento/reverter/excluir snapshot têm confirmação reforçada na UI; auditoria sem segredos/anotações.

**Comandos:** `pnpm install` · `pnpm verify` (typecheck+lint+206 testes) · `pnpm dev` · `pnpm build`.
**Empacotar:** `pnpm build && bash scripts/package-asar.sh /mnt/user-data/outputs/IVM-atualizacao-app.asar.zip` (gera `app.asar`+`app.asar.unpacked`+`ATUALIZAR.bat`). Programa completo (Electron win32-x64 45.7.0) já entregue em `IdealVirtualManager-Windows-x64.zip`. Smoke: `electron apps/desktop --smoke-test` sob Xvfb (`--no-sandbox` no container).
**Armadilhas resolvidas:** TypeScript fixado em 6.0.3 (typescript-eslint) · Electron 45 baixa binário na 1ª execução · `better-sqlite3` usa prebuilds · HTTP sobre socket TLS pinado exige `http.Agent` de uso único com keep-alive (`Connection: close` => "socket hang up") · `resources\app` (pasta) vence `app.asar` (o `.bat` apaga) · SOAP/gSOAP exige ordem do esquema nos elementos (ReconfigVM: name, guestId, annotation, numCPUs, numCoresPerSocket, memoryMB, memoryHotAddEnabled, cpuHotAddEnabled, cpuAllocation, memoryAllocation) · CPU/memória só mudam com VM desligada (ESXi recusa; mensagem é repassada).
**Próximos pedidos do dono (um por vez; ele diz quando começar):** 1) aba **Banco de dados** (MySQL/MariaDB e PostgreSQL com `mysql2`/`pg`; túnel via perfil SSH opcional; árvore de bancos/tabelas, editor SQL, grade de resultados, exportar CSV, confirmação para comandos que alteram dados, somente leitura por padrão, senha no cofre; ficaria na barra do topo ao lado de SSH) · 2) correções do que o dono reportar de SSH/console/dispositivos (pedir a mensagem exata e `%APPDATA%\\ideal-virtual-manager\\logs\\ivm.log`) · depois: criar/excluir/clonar VM, datastores/redes/hosts, tarefas/eventos, tela de auditoria, Windows usuário comum/DPAPI, ícone/instalador.

## 1. Objetivo do projeto

Desenvolver o **Ideal Virtual Manager (IVM)**, um aplicativo desktop de gerenciamento de virtualização da Ideal Informática. A interface deve oferecer inventário centralizado e operações semelhantes às de um cliente de gerenciamento de hipervisores, com console remoto quando tecnicamente suportado.

Plataformas-alvo:
- VMware ESXi 6.5, conectado diretamente ao host, sem exigir vCenter.
- VMware Workstation Pro 17, localmente no computador hospedeiro e, futuramente, por conector remoto instalado no host Workstation.
- Proxmox VE, por sua API REST.

Compatibilidade significa administrar cada plataforma por seu próprio adaptador. **Não significa** que todas as funções serão idênticas, nem que haverá migração automática/live migration entre hipervisores diferentes.

## 2. Regras obrigatórias de trabalho

1. Leia este arquivo e os documentos de `docs/` antes de alterar o projeto.
2. Siga `docs/PRODUCT.md`, `docs/ARCHITECTURE.md`, `docs/INTEGRATIONS.md`, `docs/SECURITY.md` e `docs/ACCEPTANCE.md`.
3. Trabalhe por etapas pequenas. Antes de avançar, execute testes, lint e verificação de tipos aplicáveis.
4. Não declare uma função concluída sem implementação, tratamento de erro e teste verificável.
5. Não invente endpoints, parâmetros, formatos de ticket ou capacidades. Consulte a documentação oficial da versão detectada e registre a referência técnica usada.
6. Não misture lógica de ESXi, Workstation e Proxmox na interface. Use contratos comuns e adaptadores específicos.
7. Não coloque credenciais, tokens, cookies, certificados privados ou senhas em código, logs, banco em texto puro ou arquivos versionados.
8. Não desative globalmente a validação TLS. Permita exceção somente por conexão, após exibir e confirmar a impressão digital do certificado.
9. Não execute comandos de shell concatenando entrada do usuário. Use `spawn`/execução com argumentos separados, lista permitida de executáveis e validação estrita.
10. Ações destrutivas precisam de confirmação explícita, resumo do alvo e registro de auditoria.
11. Desligamento forçado, reset, exclusão de VM, exclusão de snapshot, alteração de armazenamento/rede e reinicialização de host devem ter confirmação reforçada.
12. Não implemente operações indisponíveis em uma plataforma como se fossem suportadas. Mostre “Não suportado nesta plataforma/versão” e explique o motivo.
13. Preserve o que já funciona. Não apague arquivos ou configurações existentes para simplificar a implementação.
14. Não use dados reais de produção nos testes. Use fixtures, mocks e ambientes de laboratório.
15. Evite criar arquivos gigantes. Separe UI, serviços, contratos, adaptadores, persistência e console.
16. Mantenha documentação objetiva. Atualize `docs/ACCEPTANCE.md` e o README quando o comportamento mudar.
17. Não instale dependências globais, não altere políticas do sistema e não execute comandos administrativos sem explicar a finalidade e obter autorização.

## 3. Arquitetura definida

- Aplicativo desktop: Electron + React + TypeScript.
- Serviço local: Node.js + TypeScript, com API interna restrita a `127.0.0.1` ou IPC seguro do Electron.
- Persistência local: SQLite para inventário de conexões, preferências, metadados e auditoria não secreta.
- Segredos: armazenamento seguro do sistema operacional/Electron `safeStorage`; nunca armazenar segredo em texto puro.
- Monorepo: pnpm workspaces, com módulos separados por domínio.
- Testes: Vitest para unidade; Playwright para fluxos de interface; testes de integração com ambientes simulados e laboratórios controlados.

Estrutura desejada:
- `apps/desktop`: Electron, janelas e interface React.
- `apps/service`: orquestração local, serviços e API interna.
- `packages/core`: contratos, modelos, capacidades e erros comuns.
- `packages/providers/esxi`: adaptador vSphere Web Services (SOAP/VIM API).
- `packages/providers/workstation`: adaptador REST `vmrest` e integração `vmrun`.
- `packages/providers/proxmox`: adaptador Proxmox VE REST API.
- `packages/console`: seleção e gerenciamento dos tipos de console.
- `packages/security`: cofres, TLS, validação e autorização.
- `packages/database`: SQLite e migrações.

## 4. Contrato comum de provedor

Defina interfaces tipadas para:
- conectar, validar credenciais, desconectar e testar conectividade;
- descobrir versão e capacidades suportadas;
- listar hosts/nós, VMs/containers, armazenamentos e redes quando disponíveis;
- obter detalhes e estado de energia;
- iniciar, desligar normalmente, desligar forçado quando permitido, reiniciar e suspender quando suportado;
- listar, criar, reverter e excluir snapshots quando suportado;
- abrir console por modalidade retornada pelo adaptador;
- consultar tarefas/operações e mensagens de erro.

Cada capacidade deve retornar estado explícito: suportada, não suportada, indisponível por versão, indisponível por permissão ou ainda não implementada. Não use falsos positivos.

## 5. Regras específicas das integrações

### ESXi 6.5
- Usar a vSphere Web Services API/VIM API no endpoint `/sdk` para acesso direto ao host.
- Negociar/identificar a versão da API e limitar chamadas aos métodos disponíveis nela.
- Para console, avaliar ticket `webmks` e o VMware HTML Console SDK compatível; testar no ESXi 6.5 real.
- Manter VMware Remote Console como alternativa externa quando o console embutido não puder ser estabelecido.
- Não exigir vCenter para inventário e operações suportadas diretamente no host.

### VMware Workstation Pro 17
- Detectar o sistema operacional do host e a presença/versão de `vmrest`, `vmrun` e VMware Workstation.
- Usar a REST API oficial `vmrest` quando disponível; confirmar as operações realmente expostas pela versão instalada.
- Usar `vmrun` apenas para operações documentadas que não estejam cobertas pela API, com execução segura e timeout.
- Para console local, abrir a VM pela aplicação Workstation instalada. Não afirmar que Workstation oferece o mesmo ticket WebMKS de um ESXi.
- Se o Workstation estiver em outro computador, exigir um conector/agent instalado naquele host; não expor `vmrest` diretamente à Internet.

### Proxmox VE
- Usar a API oficial em `/api2/json`, HTTPS e autenticação por usuário/token com privilégios mínimos.
- Para console de VM QEMU, usar o fluxo documentado de ticket/proxy WebSocket e cliente noVNC compatível.
- Diferenciar VMs QEMU de containers LXC; os tipos de console e operações não são os mesmos.
- Respeitar ACLs e permissões do Proxmox. Nunca solicitar credenciais root se um token limitado for suficiente.

## 6. Console remoto

O console é um módulo isolado. A UI deve aceitar resultados como:
- `embedded-webmks`: console web VMware por SDK e ticket temporário;
- `embedded-novnc`: console web Proxmox;
- `external-vmrc`: abrir VMware Remote Console, se instalado e se a conexão/ticket for suportada;
- `local-workstation`: abrir a VM na interface local do VMware Workstation;
- `unsupported`: explicar a limitação e oferecer acesso à interface oficial do host.

Nunca persistir tickets de console. Tratar tickets como credenciais temporárias, de uso único quando aplicável. Não registrar parâmetros de ticket nos logs.

## 7. Interface esperada

- Navegação lateral em árvore: grupos/conexões → plataforma → host/nó → VM/container.
- Dashboard com estado das conexões, quantidade de VMs por estado, CPU, memória e armazenamento quando fornecidos pela API.
- Lista de VMs com busca, filtros, estado, plataforma, host/nó e endereço IP quando conhecido.
- Detalhe da VM em abas: resumo, hardware, armazenamento, rede, snapshots, tarefas e console.
- Ações com estado de carregamento, resultado real e erro acionável.
- Indicadores visíveis para conexão degradada, certificado não confiável, API incompatível e falta de permissão.
- Identidade visual Ideal Informática: branco, azul, verde e preto, sem copiar logotipos ou elementos protegidos do VMware.

## 8. Ordem de implementação

1. Fundação: monorepo, padrões, logs sem segredos, SQLite, cofre, autenticação local e UI navegável.
2. ESXi 6.5: conexão direta, inventário, estados, operações de energia e snapshots básicos.
3. Workstation 17: detecção local, inventário, energia, snapshots suportados e abertura de console local.
4. Proxmox VE: conexões, nós, QEMU/LXC, inventário, energia, snapshots e console noVNC.
5. Console VMware embutido: somente após teste de compatibilidade com ESXi 6.5; manter VMRC externo como fallback.
6. Recursos avançados: criação/edição de VMs, tarefas, armazenamento, rede, exportação/importação e backups, cada recurso com matriz de compatibilidade.

Não comece implementando todas as integrações ao mesmo tempo. Entregue uma plataforma por vez e mantenha os testes passando.

## 9. Primeira tarefa do Claude

Leia `docs/PROMPT_INICIAL.md` e todos os documentos de `docs/`. Em seguida:
1. apresente um plano técnico curto, com riscos e decisões que ainda precisam de validação;
2. crie a estrutura do monorepo e arquivos de configuração;
3. implemente somente a fundação da etapa 1;
4. adicione testes automatizados;
5. execute testes, lint e typecheck;
6. informe exatamente os arquivos criados, comandos executados, resultados e pendências.

Não implemente operações de produção nem conecte a servidores reais nesta primeira etapa.

## SSH workspace UX — versão 0.6.3.5

- Ao conectar via SSH, ocultar o navegador de servidores e mostrar um workspace integrado.
- A lateral do workspace é uma lista simples de pastas/arquivos do diretório remoto atual, não uma árvore hierárquica expandida.
- O terminal SSH permanece à direita e as sessões de outros servidores continuam montadas ao alternar o servidor selecionado.
- Clique simples seleciona um item; duplo clique abre diretórios ou solicita a abertura do arquivo remoto.
- O botão superior `Servidores` retorna à lista de perfis. `Terminal SSH` retorna ao workspace integrado. `Gerenciador SFTP` abre a tela completa de transferência na janela principal Electron.
- Não abrir seletor de pastas do sistema operacional para navegar no servidor.
- O log fica reservado no rodapé, com ação para ocultar/mostrar e limpar.
- Manter a paleta grafite, azul e verde em toda a interface.
