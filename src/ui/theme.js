const { env } = require('../config/env');

const theme = {
  // Null = sem faixa lateral | Hexadecimal = ativa a barra lateral colorida
  colors: {
    primary: null,       // Sem faixa lateral por padrao
    dark: 0x111214,      // Preto fosco
    success: 0x2ecc71,   // Verde: pagamento aprovado, entrega concluida, ticket atendido
    warning: 0xf39c12,   // Amarelo: avisos moderados, estoque baixo, aguardando cliente
    danger: 0xe74c3c,    // Vermelho: severo (MED, blacklist, risco alto, estoque zerado, erros)
    neutral: null,       // Sem faixa lateral
  },

  brand: {
    footerPrefix: 'Sistema Automatizado',
  },

  formatCurrency(cents) {
    const value = Number(cents || 0) / 100;
    return value.toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    });
  },

  parseDate(dateInput) {
    if (!dateInput) return null;
    if (dateInput instanceof Date) return dateInput;
    const raw = String(dateInput).trim();
    const iso =
      !raw.endsWith('Z') && !raw.includes('+') && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
        ? `${raw.replace(' ', 'T')}Z`
        : raw;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  },

  formatDateBR(dateInput) {
    const d = this.parseDate(dateInput);
    if (!d) return 'N/A';
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: env.timezone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(d);
  },

  formatDateISO(dateInput) {
    const d = this.parseDate(dateInput);
    if (!d) return 'N/A';
    return d.toISOString();
  },

  truncate(text, maxLen = 1800) {
    const str = String(text ?? '');
    if (str.length <= maxLen) return str;
    return `${str.slice(0, Math.max(0, maxLen - 3))}...`;
  },
};

module.exports = theme;