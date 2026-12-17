# DECISIONS.md — Decisões técnicas da Etapa 1

Decisões tomadas onde `CLAUDE.md` deixava margem. Nenhuma altera a arquitetura definida.

| # | Decisão | Motivo | Risco / o que validar |
|---|---|---|---|
| 1 | Serviço local é **biblioteca em processo** (`apps/service`) chamada por IPC; **não abre porta HTTP**. | `ARCHITECTURE.md` prefere IPC. Elimina superfície de rede, token de sessão e CSRF. | Se um dia o serviço virar processo separado, usar `utilityProcess` ou HTTP em `127.0.0.1` com token. |
| 2 | Segredos em **arquivo cifrado** (`secrets.json`, 0600) usando `safeStorage` injetado; SQLite guarda só `secretRef`. | `safeStorage` cifra mas não persiste; o blob precisa de um arquivo próprio, separado do banco. | Validar DPAPI real no Windows. No Linux sem keyring (`basic_text`) o cofre **recusa gravar**. |
| 3 | SQLite via `better-sqlite3` (síncrono, binários pré-compilados). | Maduro e simples para o volume local. | Foi carregado dentro do Electron 45 no smoke test; reconfirmar no Windows. |
| 4 | Pacotes do workspace expõem **TypeScript-fonte** (`main: src/index.ts`) e são empacotados pelo Vite. | Sem etapa de build por pacote. | Revisar se o monorepo crescer muito. |
| 5 | Novo pacote `packages/providers/mock` (provedor **simulado**). | O prompt exige dados simulados; isola fixtures da UI. | Removível quando houver adaptadores reais. |
| 6 | Capacidades do provedor simulado: só `inventory` é "suportada"; o resto é `not_implemented`. A UI **não mostra botões** de energia/snapshot/console. | `PRODUCT.md`: não apresentar botão funcional para operação simulada. | — |
| 7 | **TypeScript 6.0.3** (e não 7.x). | `typescript-eslint@8.75` declara suporte a `<6.1.0`. | Reavaliar quando o linter suportar TS 7. |
| 8 | Novas conexões nascem **somente leitura** e com **certificado pendente**. | `SECURITY.md`. | O fluxo de aceite por fingerprint (UI + captura do certificado) é da Etapa 2. A lógica (`evaluateTrust`) já existe e é testada. |
| 9 | Validação de destino bloqueia `169.254.0.0/16`, `0.0.0.0`, multicast, esquemas, caminhos e credenciais; **permite** loopback e redes privadas. | Mitigação de SSRF sem impedir laboratório e Workstation local. | Ajustar se a política da empresa exigir lista de redes permitidas. |
| 10 | Portas padrão: ESXi 443, Proxmox 8006, Workstation `vmrest` 8697. | 8006 está em `INTEGRATIONS.md`; 443 e 8697 são os padrões documentados dos produtos. | Confirmar contra a documentação das versões instaladas (regra nº 5). |
| 11 | Playwright **não** foi adicionado nesta etapa. | Os critérios da Etapa 1 são cobertos por Vitest + Testing Library + smoke test. | Adicionar para fluxos E2E reais a partir da Etapa 2. |
| 12 | ESXi via **VIM/SOAP em `/sdk`** (mesmo protocolo do vSphere Client nativo), cliente próprio com `fast-xml-parser`. | Pedido do dono: não usar o Host Client web. Sem dependência de SDK pesado. | Formato real das respostas pode diferir do fake; ver `REPORT_ETAPA2.md`. |
| 13 | TLS: sonda lê o certificado sem enviar dados; conexões usam **pin SHA-256 por conexão** conferido antes do primeiro byte. | `SECURITY.md`. Sem `rejectUnauthorized:false` fora de 2 arquivos controlados. | Certificado renovado no ESXi exige reconfirmar. |
| 14 | Sessões ficam em pool por conexão, com logout ao sair/alterar/remover. Relogin único se expirar. | Evita login a cada clique. | Senha fica em memória enquanto a sessão existir. |
| 15 | Operações exceto "Ligar" exigem `confirmed:true` também no serviço (não só na UI). | Defesa em profundidade. | — |
| 16 | Conexões de Workstation/Proxmox continuam simuladas e rotuladas "(simulada)". | Ainda sem adaptador. | — |

