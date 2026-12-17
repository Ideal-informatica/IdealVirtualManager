/** Dados institucionais centralizados para reutilização e manutenção. */
export const ABOUT_INFO = {
  brand: 'Ideal Informática',
  developer: 'Ismael Pereira',
  role: 'Desenvolvedor de programas, aplicativos e soluções tecnológicas.',
  description: 'A Ideal Informática desenvolve soluções tecnológicas, programas e aplicativos com foco em inovação, qualidade, praticidade e tecnologia.',
  links: [
    { id: 'telegram', label: 'Telegram', description: 'Canal oficial de contato', address: 't.me/idealinformatica', url: 'https://t.me/idealinformatica', icon: 'telegram' },
    { id: 'github', label: 'GitHub', description: 'Organização oficial da Ideal Informática', address: 'github.com/Ideal-informatica', url: 'https://github.com/Ideal-informatica', icon: 'github' },
    { id: 'project', label: 'Projeto Ideal Virtual Manager', description: 'Repositório oficial do aplicativo', address: 'github.com/Ideal-informatica/IdealVirtualManager', url: 'https://github.com/Ideal-informatica/IdealVirtualManager', icon: 'project' },
  ],
} as const;
