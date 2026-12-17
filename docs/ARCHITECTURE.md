# ARCHITECTURE.md — Arquitetura técnica

## Decisão principal

Aplicativo desktop Electron + React + TypeScript, com serviço local TypeScript responsável por conectar às APIs dos hipervisores. Essa arquitetura permite interface rica, console web, armazenamento local e abertura de aplicações externas instaladas no computador.

## Componentes

### Desktop (`apps/desktop`)
- Electron main process controla janelas, ciclo de vida e abertura de aplicações externas.
- React/TypeScript no renderer.
- `contextIsolation: true`, `nodeIntegration: false` e preload com API IPC estritamente tipada.
- Nunca enviar credenciais para o renderer.

### Serviço (`apps/service`)
- Orquestra provedores, operações, tarefas, logs e atualizações.
- Preferir IPC seguro entre Electron e serviço. Se for necessário HTTP local, vincular somente a `127.0.0.1`, usar token de sessão aleatório, CORS restrito e proteção contra CSRF.
- Não expor serviço local à LAN ou à Internet por padrão.

### Core (`packages/core`)
- Entidades normalizadas: Connection, Host, Node, VirtualMachine, Container, Datastore, Network, Snapshot, Task, Metric.
- Tipos de plataforma: `esxi`, `workstation`, `proxmox`.
- Contratos de provider, capabilities e console.
- Erros tipados: AuthenticationError, PermissionError, TlsTrustError, UnsupportedOperationError, VersionMismatchError, TimeoutError, ProviderUnavailableError.

### Provedores (`packages/providers/*`)

Cada provedor implementa o mesmo contrato de alto nível e conserva detalhes específicos internamente. Não espalhar verificações `if platform === ...` pela UI.

### Console (`packages/console`)

O provedor retorna um descritor de console tipado. O gerenciador de console escolhe um renderer embutido ou abertura externa. Credenciais e tickets permanecem no processo principal/serviço e não vão para logs ou banco.

### Banco (`packages/database`)

SQLite local com migrações versionadas. Armazenar conexões sem segredo, preferências, filtros, metadados, tarefas locais e auditoria. Segredos em cofre do sistema operacional, referenciados por ID.

## Contrato de capacidade

Toda operação deve ser consultada antes de mostrar ação:

```ts
 type CapabilityState =
   | { status: 'supported' }
   | { status: 'unsupported'; reason: string }
   | { status: 'version_limited'; reason: string }
   | { status: 'permission_required'; reason: string }
   | { status: 'not_implemented' };
```

O tipo acima é ilustrativo; mantenha o contrato final em `packages/core`.

## Estratégia de integração

- ESXi: API vSphere Web Services/VIM (SOAP) direta no host em `/sdk`; verificar versão da API e métodos disponíveis.
- Workstation: API REST `vmrest`, com `vmrun` cuidadosamente usado como complemento; conector remoto só em fase separada.
- Proxmox: API REST `/api2/json`, autenticação por token e ACLs; WebSocket para console conforme fluxo oficial.

## Conector Workstation remoto

A aplicação desktop deve primeiro administrar o Workstation local. Para um host Workstation remoto, desenvolver um agente pequeno, autenticado e atualizável, instalado no computador que executa o hipervisor. O agente inicia conexões de saída autenticadas para a estação de gerenciamento ou aceita conexão via VPN/mTLS configurada pelo administrador. Nunca publicar a API vmrest em uma interface pública.

## Tarefas e concorrência

- Todas as operações demoradas são representadas como Task.
- Aplicar timeout, cancelamento quando suportado e limite de concorrência por host.
- Não repetir automaticamente ações não idempotentes.
- Atualização de métricas deve ser independente de comandos de energia.

## Observabilidade

- Logs estruturados com timestamp UTC e horário local exibido na UI.
- Redação de senha, token, cookie, ticket, Authorization header, query string sensível e dados pessoais.
- Cada operação registra conexão, recurso, usuário local, resultado e correlação, sem guardar segredos.
