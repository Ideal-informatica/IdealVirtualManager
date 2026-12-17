import { ABOUT_INFO } from '../about';

type LinkIcon = 'telegram' | 'github' | 'project';

function ContactIcon({ kind }: { kind: LinkIcon }) {
  if (kind === 'telegram') {
    return (
      <svg viewBox="0 0 24 24" role="img" aria-label="Telegram">
        <path d="M23.954 4.57a2.1 2.1 0 0 0-2.95-1.24L1.23 11.2c-1.4.57-1.39 1.38-.25 1.73l5.06 1.58 1.94 6.09c.23.65.12.91.82.91.54 0 .78-.25 1.08-.55l2.44-2.37 5.09 3.76c.94.52 1.62.25 1.87-.87l3.35-15.8c.35-1.4-.53-2.03-1.48-1.62ZM8.03 14.14l11.7-7.38c.58-.35 1.11-.16.67.22l-9.67 8.73-.38 3.66-2.32-5.23Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label="GitHub">
      <path d="M12 .75C5.78.75.75 5.78.75 12c0 4.96 3.22 9.16 7.68 10.65.56.1.77-.24.77-.54v-2.08c-3.12.68-3.78-1.32-3.78-1.32-.5-1.29-1.25-1.64-1.25-1.64-1.02-.69.08-.68.08-.68 1.13.08 1.73 1.16 1.73 1.16 1.01 1.74 2.66 1.24 3.31.95.1-.74.4-1.24.72-1.53-2.49-.28-5.1-1.24-5.1-5.54 0-1.22.44-2.22 1.16-3-.12-.29-.51-1.42.11-2.96 0 0 .94-.3 3.08 1.14a10.7 10.7 0 0 1 5.61 0c2.14-1.44 3.08-1.14 3.08-1.14.62 1.54.23 2.67.11 2.96.72.78 1.16 1.78 1.16 3 0 4.31-2.62 5.25-5.12 5.53.4.35.77 1.03.77 2.07v3.08c0 .3.2.65.78.54A11.27 11.27 0 0 0 23.25 12c0-6.22-5.03-11.25-11.25-11.25Z" />
    </svg>
  );
}

function BrandMark() {
  return (
    <div className="about-brand-mark" aria-hidden="true">
      <svg viewBox="0 0 48 48">
        <rect x="12" y="12" width="24" height="24" rx="5" />
        <path d="M18 18h12v12H18zM21 21h6v6h-6zM24 3v5M24 40v5M3 24h5M40 24h5M9.2 9.2l3.5 3.5M35.3 35.3l3.5 3.5M38.8 9.2l-3.5 3.5M12.7 35.3l-3.5 3.5" />
        <path d="M19 24h-4M33 24h-4M24 19v-4M24 33v-4" />
      </svg>
    </div>
  );
}

export function AboutView() {
  return (
    <section className="about-page" aria-labelledby="about-title">
      <header className="about-hero">
        <BrandMark />
        <div className="about-hero-copy">
          <p className="about-kicker">{ABOUT_INFO.brand} · Tecnologia e desenvolvimento</p>
          <h1 id="about-title">Sobre o Desenvolvedor</h1>
          <h2>{ABOUT_INFO.developer}</h2>
          <p className="about-role">{ABOUT_INFO.role}</p>
        </div>
        <div className="about-circuit-art" aria-hidden="true">
          <svg viewBox="0 0 420 260" preserveAspectRatio="xMidYMid meet">
            <path d="M8 50h105l26 26h74M8 110h65l22 22h90l25-25h80M80 220h68l30-30h64l28 28h130M210 8v45l28 28h90M320 8v38l-25 25v35l30 30h87M8 180h38l26-26h75" />
            <path d="M113 50v-25h45M213 76v-28h54M185 132v40h-32M267 218v-42l-25-25v-20M80 154H40v-28M320 111h48" />
            <circle cx="113" cy="50" r="3.5" /><circle cx="213" cy="76" r="3.5" /><circle cx="295" cy="66" r="3.5" />
            <circle cx="80" cy="154" r="3.5" /><circle cx="267" cy="218" r="3.5" /><circle cx="320" cy="111" r="3.5" />
            <circle cx="158" cy="25" r="3" /><circle cx="368" cy="111" r="3" /><circle cx="80" cy="220" r="3" />
          </svg>
        </div>
      </header>

      <p className="about-intro">{ABOUT_INFO.description}</p>

      <section className="about-contact" aria-labelledby="about-contact-title">
        <div className="about-contact-heading">
          <h2 id="about-contact-title">Entre em contato</h2>
          <p>Canais oficiais e repositório do projeto.</p>
        </div>
        <div className="about-link-grid">
          {ABOUT_INFO.links.map((link) => (
            <a
              className={`about-link-card about-link-${link.id}`}
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${link.label}: ${link.url} (abrir link externo)`}
            >
              <span className="about-link-icon"><ContactIcon kind={link.icon} /></span>
              <span className="about-link-copy">
                <strong>{link.label}</strong>
                <small>{link.description}</small>
                <code>{link.address}</code>
              </span>
              <span className="about-link-arrow" aria-hidden="true">↗</span>
            </a>
          ))}
        </div>
      </section>

      <footer className="about-footer">
        <p>© {new Date().getFullYear()} {ABOUT_INFO.brand}. Todos os direitos reservados.</p>
        <p>Desenvolvido por {ABOUT_INFO.developer}.</p>
      </footer>
    </section>
  );
}
