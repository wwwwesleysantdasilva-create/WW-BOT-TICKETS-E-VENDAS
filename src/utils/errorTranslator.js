function extractGatewayDetail(err) {
  const data = err?.response?.data;
  if (!data) return '';
  if (typeof data === 'string') return data.trim();
  if (typeof data.message === 'string') return data.message.trim();
  if (typeof data.error === 'string') return data.error.trim();
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    return data.errors.map((e) => (typeof e === 'string' ? e : e.message || JSON.stringify(e))).join('; ');
  }
  if (data.errors && typeof data.errors === 'object') {
    return Object.entries(data.errors)
      .map(([field, msgs]) => `${field}: ${Array.isArray(msgs) ? msgs.join(', ') : msgs}`)
      .join(' | ');
  }
  return '';
}

function translateError(err, fallback = 'Ocorreu uma falha interna inesperada.') {
  if (!err) return fallback;

  const raw = typeof err === 'string' ? err : err.message || fallback;
  const status = err?.response?.status || Number((raw.match(/status code (\d{3})/i) || [])[1]);
  const apiDetail = extractGatewayDetail(err);

  if (status === 401 || status === 403) {
    return `Autenticacao recusada pelo gateway (HTTP ${status}). Verifique se o token/chave da API esta correto e ativo.`;
  }
  if (status === 404) {
    return 'Endpoint ou cobranca nao encontrada no gateway (HTTP 404). Verifique a Base URL configurada.';
  }
  if (status === 422) {
    return apiDetail
      ? `O gateway recusou os dados enviados (HTTP 422): ${apiDetail}`
      : 'O gateway recusou os dados enviados (HTTP 422). Verifique o valor minimo, token ou formato da PUBLIC_BASE_URL.';
  }
  if (status === 429) {
    return 'Muitas requisicoes seguidas no gateway (HTTP 429). Aguarde alguns segundos e tente novamente.';
  }
  if (status >= 500 && status <= 599) {
    return `Servidor do gateway Pix temporariamente instavel (HTTP ${status}). Tente novamente em instantes.`;
  }

  if (/ECONNABORTED|ETIMEDOUT|timeout/i.test(raw)) {
    return 'Tempo limite esgotado ao aguardar resposta do servidor externo.';
  }
  if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(raw)) {
    return 'Nao foi possivel conectar ao servidor do gateway Pix. Verifique a URL configurada.';
  }
  if (/FOREIGN KEY constraint failed/i.test(raw)) {
    return 'Este registro possui vinculos ativos no banco de dados e nao pode ser removido diretamente.';
  }
  if (/UNIQUE constraint failed/i.test(raw)) {
    return 'Ja existe um registro cadastrado com esse mesmo identificador ou codigo.';
  }
  if (/SQLITE_BUSY/i.test(raw)) {
    return 'Banco de dados ocupado no momento. Tente novamente em 2 segundos.';
  }
  if (/Missing Permissions|Missing Access/i.test(raw)) {
    return 'O bot nao possui permissao suficiente neste canal ou topico do Discord.';
  }

  return apiDetail ? `${raw} (${apiDetail})` : raw;
}

module.exports = {
  translateError,
  extractGatewayDetail,
};