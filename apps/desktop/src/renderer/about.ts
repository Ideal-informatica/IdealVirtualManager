/** Dados institucionais centralizados para reutilização e manutenção. */
export const ABOUT_INFO = {
  brand: 'Ideal Informática',
  developer: 'Ismael Pereira',
  role: 'Desenvolvimento de programas, aplicativos e soluções tecnológicas.',
  description: 'A Ideal Informática trabalha no desenvolvimento de software e aplicativos próprios, buscando transformar necessidades de tecnologia em ferramentas práticas, organizadas e confiáveis.',
  projectDescription: 'O Ideal Virtual Manager faz parte desse trabalho. É um aplicativo desktop voltado ao gerenciamento de ambientes de virtualização e servidores, reunindo recursos administrativos em uma única interface, incluindo conexões SSH e gerenciamento de arquivos por SFTP.',
  focus: [
    'Desenvolvimento e evolução de programas e aplicativos.',
    'Ferramentas para administração de servidores e ambientes de virtualização.',
    'Recursos de acesso remoto, SSH e transferência de arquivos SFTP.',
    'Soluções voltadas à organização e à produtividade na infraestrutura de TI.',
  ],
  links: [
    { id: 'telegram', label: 'Telegram', description: 'Canal oficial de contato', address: 't.me/idealinformatica', url: 'https://t.me/idealinformatica', icon: 'telegram' },
    { id: 'github', label: 'GitHub', description: 'Organização oficial da Ideal Informática', address: 'github.com/Ideal-informatica', url: 'https://github.com/Ideal-informatica', icon: 'github' },
    { id: 'project', label: 'Projeto Ideal Virtual Manager', description: 'Repositório oficial do aplicativo', address: 'github.com/Ideal-informatica/IdealVirtualManager', url: 'https://github.com/Ideal-informatica/IdealVirtualManager', icon: 'project' },
  ],
} as const;
