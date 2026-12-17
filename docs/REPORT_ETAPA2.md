# Relatório da Etapa 2 — ESXi 6.5 (v0.2.0)

Data: 2026-12-14. **Validado apenas contra um ESXi falso.** Nenhum ESXi real foi contatado.

## Verificação executada
| Item | Resultado |
|---|---|
| `pnpm typecheck` | OK (8 pacotes) |
| `pnpm lint` | OK |
| `pnpm test` | **112/112** (21 do provedor ESXi, 13 serviço+ESXi, 14 serviço, 30 segurança, 6 banco, 10 estáticos, 7 main, 11 UI) |
| `pnpm build` | OK |
| `app.asar` aberto no Electron/Xvfb (`--smoke-test`) | OK: janela, API exposta, renderer isolado |

## Implementado
Cliente VIM/SOAP (`RetrieveServiceContent`, `Login/Logout`, `CreateContainerView`, `RetrieveProperties`, tarefas); inventário (hosts, VMs sem templates, datastores, redes); métricas reais (`quickStats`, datastores); energia (ligar, desligar/reiniciar convidado, suspender, forçar desligamento); snapshots (listar com hierarquia, criar, reverter, excluir); relogin em sessão expirada; fluxo de confirmação de certificado; migração v2 (`username`); auditoria.

## Limitações (honestas)
- **ESXi real não testado.** O fake foi escrito a partir da documentação da API VIM; diferenças reais de XML/versão podem aparecer. Em caso de erro, enviar a mensagem exata e `%APPDATA%\ideal-virtual-manager\logs\ivm.log`.
- Snapshots (reverter/excluir) são destrutivos: **testar primeiro em VM descartável**.
- Desligar/reiniciar convidado dependem do VMware Tools; o ESXi só confirma o recebimento do comando.
- Console, VMRC, ícone, instalador, assinatura, Windows como usuário comum e DPAPI: pendentes.
