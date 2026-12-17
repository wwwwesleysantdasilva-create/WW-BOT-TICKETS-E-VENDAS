const axios = require('axios');
const https = require('https');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');
const { translateError } = require('../utils/errorTranslator');

const TOKEN_CACHE = new Map();

function normalizePem(rawValue) {
  const value = String(rawValue || '').trim();
  if (!value) return null;

  if (value.includes('-----BEGIN')) {
    const normalized = value.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
    return Buffer.from(normalized, 'utf8');
  }

  // Suporta certificado/chave colados em Base64
  try {
    const compact = value.replace(/\s+/g, '');
    const decoded = Buffer.from(compact, 'base64').toString('utf8');
    if (decoded.includes('-----BEGIN')) {
      return Buffer.from(decoded.replace(/\r\n/g, '\n'), 'utf8');
    }
  } catch {
    // Segue para retorno nulo abaixo
  }

  return null;
}

class InterGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('inter', credentials);

    const isSandbox =
      credentials.sandbox === true ||
      String(credentials.sandbox || '').toLowerCase() === 'true';

    this.isSandbox = isSandbox;
    this.baseUrl = (
      credentials.base_url ||
      (isSandbox
        ? 'https://cdpj-sandbox.partners.uatinter.co'
        : 'https://cdpj.partners.bancointer.com.br')
    ).replace(/\/+$/, '');

    this.clientId = String(credentials.client_id || '').trim();
    this.clientSecret = String(credentials.client_secret || '').trim();
    this.pixKey = String(credentials.pix_key || '').trim();
    this.certRaw = String(credentials.cert_crt || credentials.cert_pem || credentials.certificate || '').trim();
    this.keyRaw = String(credentials.cert_key || credentials.key_pem || credentials.private_key || '').trim();
    this.passphrase = String(credentials.cert_passphrase || '').trim();
    this.accountNumber = String(credentials.account_number || credentials.conta_corrente || '').trim();
    this.scope = String(credentials.scope || 'cob.write cob.read pix.read').trim();
    this.webhookSecret = String(credentials.webhook_secret || env.webhookSecret || '').trim();
  }

  getCacheKey() {
    return crypto
      .createHash('sha256')
      .update(`${this.baseUrl}|${this.clientId}|${this.clientSecret}|${this.scope}|${this.accountNumber}`)
      .digest('hex');
  }

  getHttpsAgent() {
    const certBuf = normalizePem(this.certRaw);
    const keyBuf = normalizePem(this.keyRaw);

    if (!certBuf || !keyBuf) {
      throw new Error(
        'Certificado (.crt) ou Chave Privada (.key) do Banco Inter invalidos ou nao preenchidos. Use PEM ou Base64.'
      );
    }

    try {
      const options = {
        cert: certBuf,
        key: keyBuf,
        rejectUnauthorized: true,
      };
      if (this.passphrase) {
        options.passphrase = this.passphrase;
      }
      return new https.Agent(options);
    } catch (err) {
      throw new Error(`Falha ao carregar certificado mTLS do Banco Inter: ${err.message}`);
    }
  }

  async getAccessToken(forceRefresh = false) {
    if (!this.clientId || !this.clientSecret) {
      throw new Error('Client ID ou Client Secret do Banco Inter nao configurados.');
    }

    const cacheKey = this.getCacheKey();
    if (!forceRefresh) {
      const cached = TOKEN_CACHE.get(cacheKey);
      if (cached && cached.accessToken && Date.now() < cached.expiresAt) {
        return cached.accessToken;
      }
    }

    const body = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      grant_type: 'client_credentials',
      scope: this.scope,
    });

    const httpsAgent = this.getHttpsAgent();

    try {
      const { data } = await axios.post(`${this.baseUrl}/oauth/v2/token`, body.toString(), {
        httpsAgent,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        timeout: 15000,
      });

      const accessToken = String(data?.access_token || '').trim();
      if (!accessToken) {
        throw new Error('Resposta OAuth2 do Banco Inter sem access_token.');
      }

      const expiresInSec = Math.max(120, Number(data?.expires_in || 3600));
      TOKEN_CACHE.set(cacheKey, {
        accessToken,
        expiresAt: Date.now() + (expiresInSec - 60) * 1000,
      });

      return accessToken;
    } catch (err) {
      TOKEN_CACHE.delete(cacheKey);
      throw new Error(translateError(err));
    }
  }

  async requestWithAuth(config, allowRetry = true) {
    const token = await this.getAccessToken(false);
    const httpsAgent = this.getHttpsAgent();

    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(config.headers || {}),
      Authorization: `Bearer ${token}`,
    };

    if (this.accountNumber) {
      headers['x-conta-corrente'] = this.accountNumber;
    }

    try {
      return await axios({
        timeout: 15000,
        ...config,
        headers,
        httpsAgent,
      });
    } catch (err) {
      if (allowRetry && err?.response?.status === 401) {
        TOKEN_CACHE.delete(this.getCacheKey());
        return this.requestWithAuth(config, false);
      }
      throw err;
    }
  }

  generateTxid(orderId) {
    const cleanOrder = String(orderId || '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 12);
    const randomHex = crypto.randomBytes(16).toString('hex');
    return `${cleanOrder}${randomHex}`.slice(0, 32);
  }

  buildChargeResult(data, fallbackTxid, orderId, description) {
    const externalId = String(data?.txid || fallbackTxid || '');
    const copyPaste = String(data?.pixCopiaECola || data?.emv || data?.qr_code || '');

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada do Banco Inter ao criar Pix para ${orderId}.`);
    }

    return {
      gateway: this.name,
      external_id: externalId,
      txid: externalId,
      pix_copy_paste: copyPaste,
      raw: data,
      description,
    };
  }

  async createCharge({ orderId, amountCents, description, customerName, customerTaxId }) {
    if (!this.pixKey) {
      throw new Error('Chave Pix do Banco Inter nao configurada.');
    }

    const amount = Math.round(Number(amountCents));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`Valor invalido para cobranca Banco Inter (${orderId}).`);
    }

    const expiresSec = Math.max(120, Math.min(86400, Number(process.env.PIX_EXPIRATION_SECONDS || 900)));
    const txid = this.generateTxid(orderId);
    const safeDesc = String(description || `Pedido ${orderId}`).trim().slice(0, 140);

    const payload = {
      calendario: {
        expiracao: expiresSec,
      },
      valor: {
        original: (amount / 100).toFixed(2),
      },
      chave: this.pixKey,
      solicitacaoPagador: safeDesc,
    };

    const cleanTaxId = String(customerTaxId || '').replace(/\D/g, '');
    const cleanName = String(customerName || '').trim().slice(0, 200);
    if (cleanTaxId.length === 11 || cleanTaxId.length === 14) {
      payload.devedor = {
        ...(cleanTaxId.length === 11 ? { cpf: cleanTaxId } : { cnpj: cleanTaxId }),
        nome: cleanName || 'Cliente Loja',
      };
    }

    try {
      const { data } = await this.requestWithAuth({
        method: 'PUT',
        url: `${this.baseUrl}/pix/v2/cob/${encodeURIComponent(txid)}`,
        data: payload,
      });
      return this.buildChargeResult(data, txid, orderId, description);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  async checkStatus(externalId) {
    if (!externalId) {
      throw new Error('TxID invalido para consulta no Banco Inter.');
    }

    try {
      const { data } = await this.requestWithAuth({
        method: 'GET',
        url: `${this.baseUrl}/pix/v2/cob/${encodeURIComponent(String(externalId))}`,
      });
      return this.formatTransactionData(data, externalId);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  validateWebhookSignature(req) {
    if (!this.webhookSecret) return true;
    const provided = req.query?.secret || req.headers['x-webhook-secret'] || '';
    return safeEqual(String(provided), this.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const items = Array.isArray(body)
      ? body
      : Array.isArray(body.pix)
        ? body.pix
        : body.pix
          ? [body.pix]
          : [body];

    const pixEvent = items.find((item) => item && item.txid) || items[0] || {};
    const externalId = String(pixEvent.txid || body.txid || '').trim();
    if (!externalId) {
      return null;
    }

    const eventData = this.formatTransactionData({ pix: [pixEvent], txid: externalId }, externalId);

    try {
      const remote = await this.checkStatus(externalId);
      const merged = {
        ...remote,
        txid: remote.txid || eventData.txid,
        end_to_end_id: remote.end_to_end_id || eventData.end_to_end_id,
        payer_name: remote.payer_name || eventData.payer_name,
        payer_document: remote.payer_document || eventData.payer_document,
        payer_bank: remote.payer_bank || eventData.payer_bank,
        amount_cents: remote.amount_cents || eventData.amount_cents,
      };
      if (merged.status === 'PENDING' && pixEvent.endToEndId) {
        merged.status = 'PAID';
      }
      return merged;
    } catch {
      if (pixEvent.endToEndId && eventData.status === 'PENDING') {
        eventData.status = 'PAID';
      }
      return eventData;
    }
  }

  formatTransactionData(data = {}, fallbackId = '') {
    const pixList = Array.isArray(data.pix) ? data.pix : [];
    const pixEntry = pixList[0] || null;
    const pagador = pixEntry?.pagador || data.pagador || {};
    const devedor = data.devedor || {};

    const rawStatus = String(data.status || '').toUpperCase().trim();
    let status;
    if (rawStatus === 'REMOVIDA_PELO_PSP' || rawStatus === 'REMOVIDA_PELO_USUARIO_RECEBEDOR') {
      status = 'EXPIRED';
    } else if (rawStatus === 'CONCLUIDA') {
      status = 'PAID';
    } else {
      status = this.normalizeStatus(data.status);
    }

    if (status === 'PENDING' && pixEntry?.endToEndId) {
      status = 'PAID';
    }

    const rawAmountStr = pixEntry?.valor ?? data.valor?.original ?? 0;
    const parsedAmount = Number(String(rawAmountStr).replace(',', '.'));
    const amountCents = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.round(parsedAmount * 100) : 0;

    return {
      gateway: this.name,
      external_id: String(data.txid || pixEntry?.txid || fallbackId),
      txid: String(data.txid || pixEntry?.txid || fallbackId),
      end_to_end_id: pixEntry?.endToEndId || data.endToEndId || null,
      status,
      amount_cents: amountCents,
      payer_name: pagador.nome || devedor.nome || null,
      payer_document: pagador.cpf || pagador.cnpj || devedor.cpf || devedor.cnpj || null,
      payer_bank: pagador.ispb ? String(pagador.ispb) : null,
      paid_at: pixEntry?.horario || data.calendario?.criacao || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.clientId || !this.clientSecret || !this.pixKey) {
      return {
        ok: false,
        message: 'Preencha Client ID, Client Secret, Chave Pix, Certificado (.crt) e Chave (.key).',
      };
    }

    try {
      await this.getAccessToken(true);
      const res = await this.requestWithAuth(
        {
          method: 'GET',
          url: `${this.baseUrl}/pix/v2/cob/00000000000000000000000000000000`,
          validateStatus: () => true,
        },
        false
      );

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          message: `Token OAuth2 obtido, mas sem permissao na API Pix (HTTP ${res.status}). Verifique os escopos cob.read e cob.write.`,
        };
      }

      const modeLabel = this.isSandbox ? 'Sandbox' : 'Producao';
      return { ok: true, message: `Conexao mTLS validada com Banco Inter (${modeLabel}, HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, message: `Falha ao conectar no Banco Inter: ${translateError(err)}` };
    }
  }
}

module.exports = InterGateway;