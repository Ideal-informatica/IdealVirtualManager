# Histórico de alterações — Ideal Virtual Manager

Registro da série 0.7, associado aos commits originais do aplicativo. Consulte os [Releases](https://github.com/Ideal-informatica/IdealVirtualManager/releases) para baixar as distribuições. As versões antigas são mantidas para rastreabilidade; recomenda-se a versão mais recente para uso.

## 0.7.16 — em desenvolvimento

- Ponte de clipboard de texto bidirecional dentro do console IVM via API nativa Guest Operations do ESXi; substitui o atalho para cliente externo introduzido na 0.7.15.
- Autenticação explícita com as credenciais do usuário da sessão gráfica, exclusivamente em memória; execução de operações específicas de clipboard e transferência por ticket de arquivo temporário no ESXi confiável, com limpeza ao final. Sem simulação de Enter/Tab e sem serviço de rede adicional.
- Windows/Windows Server gráfico e Linux X11/Wayland (VMware Tools, sessão interativa e utilitário nativo de clipboard compatível); em servidor Linux sem desktop, use SSH integrado. Suporte de texto até 1 MiB, não de arquivos ou imagens.
- Operações restritas ao console autorizado, à VM e à aba ativa nas janelas de console; rejeita somente leitura, tickets externos e operações simultâneas. Compatibilidade com convidados reais a validar.

## 0.7.15 — compilação de teste

- Console ESXi: opção de abrir a VM selecionada no VMware Remote Console (VMRC) instalado, mantendo a sessão integrada e as abas existentes. Disponível na barra do console e no menu da VM.
- Alternativa oficial para clipboard bidirecional em hosts cujo WebMKS não compartilha o clipboard. Mantida a colagem sem digitação simulada no console integrado; a disponibilidade depende do transporte e do convidado.
- URI construída no processo principal somente com endereço, porta e MOID validados; sem senha ou ticket, sem desativar validação TLS do IVM e sem abertura externa para perfis somente leitura. O cliente VMRC pode pedir login e confirmar o certificado separadamente.
- Testes de autorização por aba ativa, modo somente leitura, destinos inválidos, IPv6, falha do cliente e preservação do console integrado.

## 0.7.14 — compilação de teste

- Correção crítica no console ESXi: removida a conversão de texto em teclas. O conteúdo é transferido pelo clipboard RFB nativo; Ctrl+V e Ctrl+Shift+V enviam apenas os atalhos do convidado, sem Enter/Tab artificiais, inclusive com texto multilinha e quebra de linha final.
- Cópia VM → PC automática e silenciosa; colagem PC → VM sincroniza antes do atalho, dentro ou fora da tela da VM. Mantidas as restrições de clipboard e somente leitura.
- Proteção contra colagem atrasada após desconexão ou troca de aba, falhas de leitura e repetição do atalho. A integração depende do suporte nativo do servidor e do convidado; não há fallback de digitação.

## 0.7.13 — compilação de teste

- Console ESXi: negociação explícita de pixels BGR de 32 bits e troca exata dos canais vermelho/azul no framebuffer, mantendo verde e transparência; modo RGB alternativo memorizado por servidor.
- Ctrl+C e Ctrl+V na área local do console (incluindo abas); Ctrl+Shift+C para terminais. Dentro da tela da VM, teclado nativo do convidado preservado.
- Colagem de texto multilinha e tabulações por ação explícita, sem confirmação, mantendo a opção de sincronização nativa e respeitando permissões de clipboard/somente leitura.
- Seleção de abas sem roubar o foco para o framebuffer; testes dos atalhos, da negociação e do seletor de cores.

## 0.7.12 — compilação de teste

- Console ESXi: preferência por encodings RFB sem perdas, sem JPEG/H.264/CopyRect; melhora de compatibilidade visual a validar em hosts reais.
- Colagem explícita por eventos de teclado, sincronização nativa separada, sem notificação de sucesso PC → VM; confirmação para Enter/Tab e limite de texto, mantendo restrições de leitura/clipboard.
- Janela de consoles com abas, sessões persistentes ao alternar, rolagem, fechamento por botão central, destaque para janela própria (reconecta somente o console destacado).
- Tela cheia nativa no Windows com retorno ao modo normal; barra permanece disponível; Escape sai da tela cheia.

## 0.7.11 — compilação de teste

- Console ESXi integrado e em janela independente: comandos e estado da conexão apresentados por ícones acessíveis, com dicas ao passar o mouse.
- Ajuste à janela com botão alternável e estado visual; ocultado o texto redundante de conexão e a descrição de copiar/colar habilitado, preservando avisos, permissões e funções.
- Desconexão manual atualiza o indicador imediatamente; testes de interação, reconexão, tela cheia e modo somente leitura.

## [0.7.10](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.10) — 2026-12-28

- Novo inventário de VMs com ícones de energia e colunas de espaço provisionado, utilizado, IP, memória e DNS.
- Painel com totais clicáveis, filtros de estado, indicadores por plataforma configurada e contagem de containers Docker.
- Ações de VM com ícones, correção do fundo claro na edição e menu nativo superior ocultado.
- ESXi: remover do inventário preservando arquivos ou excluir do disco via API nativa, com confirmação reforçada e VM desligada.
- Console remoto em janela independente por VM, com memória de posição/tamanho e acesso restrito à própria máquina.
- Mecanismo de importação e medição da 0.7.9 preservado; 354 testes automatizados aprovados.

## [0.7.9](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.9) — 2026-12-28

- Monitoramento de transferência com direção explícita: envio do PC ao ESXi e recebimento do ESXi ao PC.
- Velocidade real em MB/s, percentual, volume transferido e previsão de conclusão quando calculável.
- Medição do payload sem requisições adicionais ao servidor; fluxo NFC da 0.7.8 preservado.

## [0.7.8](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.8) — 2026-12-27

- Restauração da sequência nativa SOAP de importação, com consultas sequenciais e RetrieveProperties para acompanhar a sessão NFC.
- Sessão de implantação exclusiva, isolada do monitoramento, inventário e TaskManager.
- Preservação do descritor OVF original por padrão, do cancelamento, do histórico e das correções de compatibilidade.

## [0.7.7](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.7) — 2026-12-27

- Monitoramento da preparação NFC sem limite arbitrário de 120 segundos, aguardando o estado real ou cancelamento.
- Remoção da confirmação redundante de importação; as validações e permissões permanecem.
- Tentativa de consultar a sessão NFC com RetrievePropertiesEx, posteriormente substituída na 0.7.8.

## [0.7.6](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.6) — 2026-12-27

- Validação de destino OVA/OVF delegada ao ESXi via CreateImportSpec, ImportVApp e sessão NFC.
- Remoção da consulta de pasta paralela que podia bloquear a implantação; a restauração VMX continua protegida contra sobrescrita.

## [0.7.5](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.5) — 2026-12-27

- Painel inferior recolhível de tarefas nativas do TaskManager do ESXi, sincronizado também com operações de outros clientes.
- Tentativa de agilizar a consulta prévia de destino; a estratégia foi substituída na 0.7.6.

## [0.7.4](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.4) — 2026-12-27

- Uptime com dias, horas, minutos e segundos; atualização leve de métricas de CPU e RAM enquanto as informações do host estão abertas.
- Diagnóstico das etapas de preparação da importação, tempo total e tempo por etapa.
- Validação prévia de conflitos no destino e registro local das tarefas. A renomeação não movimenta os arquivos da VM.

## [0.7.3](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.3) — 2026-12-27

- Diálogo de importação com histórico antes da seleção de um arquivo novo.
- Transferência com buffer de 1 MiB, métricas de velocidade e cancelamento durante a importação.
- Nova aba Informações do servidor ESXi e opção de renomear VMs sem mover seus arquivos.
- Teste de regressão dos buffers NFC com tolerância para ambientes de CI mais lentos.

## [0.7.2](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.2) — 2026-12-27

- Histórico de até 20 arquivos selecionados e memorização da pasta de importação.
- Projeção de espaço provisionado nos datastores baseada em dados fornecidos pelo ESXi.
- Opção explícita de ignorar mídias ISO no descritor durante o deploy, sem alterar o backup original.

## [0.7.1](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.1) — 2026-12-27

- Correção da leitura de referências NFC vinculadas à sessão do ESXi, inclusive referências mais longas.
- Suporte aos endpoints de upload do HostAgent em /ha-nfc/ e /nfc/, com validação do host e certificado confirmado.

## [0.7.0](https://github.com/Ideal-informatica/IdealVirtualManager/releases/tag/v0.7.0) — 2026-12-27

- Novo padrão de versionamento A.B.C, com a versão centralizada no manifesto do aplicativo e exibida na barra de título.
- Importação OVA/OVF/VMX movida para o cabeçalho do servidor ESXi.
- Exploradores de datastores independentes, acessíveis pela seção do host; inventário de VMs em ordem alfanumérica.
