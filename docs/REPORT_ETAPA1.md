# Relatório da Etapa 1 — Fundação

Data: 2026-12-13. Escopo: somente fundação, dados simulados. **Nenhum host real foi contatado.**

## Ambiente usado

Linux (container), sem GUI real (Xvfb), executado como root. **Não foi testado no Windows.**

| Componente | Versão |
|---|---|
| Node.js | v22.23.5 |
| pnpm | 12.29.0 |
| typescript | 6.0.3 |
| vitest | 5.1.2 |
| eslint | 10.17.0 |
| typescript-eslint | 8.75.0 |
| @testing-library/react | 16.3.3 |
| jsdom | 31.2.0 |
| electron | 45.7.0 |
| electron-vite | 6.0.0 |
| vite | 8.4.2 |
| react | 19.3.1 |
| react-dom | 19.3.1 |
| @vitejs/plugin-react | 6.3.1 |
| better-sqlite3 | 13.2.0 |

## Comandos executados (instalação limpa: `node_modules` e lockfile apagados antes)

| Comando | Resultado |
|---|---|
| `pnpm install` | OK, 249 pacotes, sem avisos de peer dependency |
| `pnpm typecheck` | OK, 7 pacotes sem erros |
| `pnpm lint` | OK, 0 erros |
| `pnpm test` | **71/71 aprovados** em 6 arquivos |
| `pnpm build` | OK (main, preload e renderer) |
| Smoke test (`electron . --smoke-test` sob Xvfb) | Saída 0: janela abriu, `window.ivm` exposto, `require`/`process` ausentes no renderer, 3 itens de navegação |

## Problemas encontrados e corrigidos durante a etapa

1. **CSP de produção** permitia `'unsafe-inline'` em estilos. Corrigido: só o modo dev permite.
2. **Redação de segredos** não cobria `senha=`. Corrigido (mensagens do app são em português).
3. **TypeScript 7** é incompatível com o `typescript-eslint`. Fixado em 6.0.3.
4. Chave `onlyBuiltDependencies` era desnecessária (Electron 45 baixa o binário na primeira execução). Removida.

## O que foi implementado

- Monorepo pnpm: `apps/desktop`, `apps/service`, `packages/{core,database,security,shared}`, `packages/providers/mock`.
- `core`: entidades, erros tipados, matriz de capacidades explícita, contrato `Provider` e `ConsoleDescriptor`.
- `security`: redação de segredos, logger JSON em UTC, cofre cifrado, fingerprint TLS por conexão, validação de destino.
- `database`: SQLite com migrações versionadas e transacionais, repositórios de conexões e auditoria.
- `service`: CRUD de conexões com validação, teste de conexão simulado, inventário, dashboard, auditoria.
- `desktop`: Electron isolado (sandbox, CSP, navegação bloqueada, IPC com remetente verificado), UI React em pt-BR.

## Limitações conhecidas (honestas)

- **Windows não testado** (app como usuário comum, `safeStorage`/DPAPI, caminho do `userData`, build de instalador).
- O cofre foi testado com cifra de teste; o `safeStorage` real só foi exercitado como "indisponível" (Linux sem keyring), caso em que ele recusa gravar.
- **Sem integração real**: nenhum adaptador ESXi/Workstation/Proxmox existe. O teste de conexão é simulado e rotulado como tal.
- Aceite de certificado por fingerprint: a lógica existe e é testada, mas **não há tela** nem captura do certificado (Etapa 2).
- Não há testes E2E com Playwright. Não há empacotamento/instalador.
- Perfis (Administrador/Operador/Leitor): só administrador local, conforme permitido.
- Auditoria é gravada, mas ainda não há tela para consultá-la.
- Árvore lateral mostra conexão (com plataforma) → host → VM; ainda não há nível de agrupamento de conexões.

## Como rodar

```
pnpm install
pnpm verify        # typecheck + lint + testes
pnpm dev           # abre o aplicativo em modo desenvolvimento
pnpm build && pnpm --filter @ivm/desktop smoke
```
