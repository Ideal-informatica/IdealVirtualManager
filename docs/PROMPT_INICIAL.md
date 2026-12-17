# Prompt inicial para Claude Code

Leia primeiro `CLAUDE.md` e todos os documentos de `docs/`. O projeto é o Ideal Virtual Manager, um aplicativo desktop da Ideal Informática para gerenciar VMware ESXi 6.5, VMware Workstation Pro 17 e Proxmox VE.

Siga a arquitetura e as regras já documentadas. Não tente implementar todas as plataformas de uma vez. Comece pela Etapa 1 de `CLAUDE.md` e `docs/ACCEPTANCE.md`.

Antes de escrever código:
1. confirme a estrutura do diretório e os arquivos existentes;
2. identifique decisões técnicas que exigem validação e explique os riscos;
3. proponha a estrutura do monorepo e a lista exata de dependências;
4. não substitua a arquitetura definida sem apresentar justificativa técnica.

Depois implemente a fundação: Electron + React + TypeScript, serviço local, contratos centrais, SQLite com migrações, armazenamento seguro de credenciais, logs com redação de segredos, interface inicial e testes automatizados.

Não conecte a hosts reais, não execute operações de energia, não altere configurações de rede e não solicite credenciais de produção nesta etapa. Use dados simulados.

Ao finalizar, execute testes, lint e typecheck. Informe comandos e resultados reais. Se algum comando falhar, corrija a causa e execute novamente. Não declare concluído o que não foi testado.
