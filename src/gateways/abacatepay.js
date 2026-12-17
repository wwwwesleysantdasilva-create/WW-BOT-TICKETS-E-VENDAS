const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');
const { translateError } = require('../utils/errorTranslator');

class AbacatePayGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('abacatepay', credentials);
    this.baseUrl = (credentials.base_url || 'https://api.abacatepay.com').replace(/\/+$/, '');
    this.apiKey = String(credentials.api_key || credentials.token || '').trim();
    this.webhookSecret = String(credentials.webhook_secret || env.webhookSecret || '').trim();
  }

  getHeaders() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  buildChargeResult(rawPayload, orderId, description) {
    const data = rawPayload?.data || rawPayload || {};
    const externalId = String(data.id || data.pixId || data.chargeId || '');
    const copyPaste =
      data.brCode ||
      data.brcode ||
      data.qrCode ||
      data.qr_code ||
      data.pixCopyPaste ||
      data.pix_copy_paste ||
      data.emv ||
      '';

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada da AbacatePay ao criar Pix para ${orderId}.`);
    }

    return {
      gateway: this.name,
      external_id: externalId,
      txid: data.txid || externalId,
      pix_copy_paste: copyPaste,
      raw: data,
      description,
    };
  }

  buildWebhookUrl() {
    const rawBaseUrl = String(env.publicBaseUrl || '').trim().replace(/\/+$/, '');
    if (!rawBaseUrl) return null;
    const normalizedBase = /^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : `https://${rawBaseUrl}`;
    const secretParam = this.webhookSecret ? `?secret=${encodeURIComponent(this.webhookSecret)}` : '';
    return `${normalizedBase}/webhooks/abacatepay${secretParam}`;
  }

  async createCharge({ orderId, amountCents, description, customerEmail }) {
    if (!this.apiKey) {
      throw new Error('API Key da AbacatePay nao configurada.');
    }

    const amount = Math.round(Number(amountCents));
    const expiresIn = Math.max(120, Math.min(86400, Number(process.env.PIX_EXPIRATION_SECONDS || 900)));
    const webhookUrl = this.buildWebhookUrl();

    const v2Payload = {
      amount,
      expiresIn,
      description: String(description || `Pedido ${orderId}`).slice(0, 140),
      metadata: {
        orderId: String(orderId),
        externalId: String(orderId),
      },
      ...(webhookUrl ? { webhookUrl } : {}),
      ...(customerEmail ? { customer: { email: customerEmail } } : {}),
    };

    try {
      const { data } = await axios.post(`${this.baseUrl}/v2/transparents/create`, v2Payload, {
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.buildChargeResult(data, orderId, description);
    } catch (err) {
      const status = err?.response?.status;
      if (status === 404 || status === 405) {
        try {
          const { data } = await axios.post(
            `${this.baseUrl}/v1/pixQrCode/create`,
            {
              amount,
              expiresIn,
              description: String(description || `Pedido ${orderId}`).slice(0, 140),
              metadata: { orderId: String(orderId) },
            },
            {
              headers: this.getHeaders(),
              timeout: 15000,
            }
          );
          return this.buildChargeResult(data, orderId, description);
        } catch (v1Err) {
          throw new Error(translateError(v1Err));
        }
      }
      throw new Error(translateError(err));
    }
  }

  async checkStatus(externalId) {
    if (!this.apiKey) {
      throw new Error('API Key da AbacatePay nao configurada.');
    }

    const encodedId = encodeURIComponent(String(externalId));

    try {
      const { data } = await axios.get(`${this.baseUrl}/v2/transparents/check`, {
        params: { id: externalId },
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.formatTransactionData(data?.data || data, externalId);
    } catch {
      try {
        const { data } = await axios.get(`${this.baseUrl}/v1/pixQrCode/check`, {
          params: { id: externalId },
          headers: this.getHeaders(),
          timeout: 15000,
        });
        return this.formatTransactionData(data?.data || data, externalId);
      } catch (err) {
        throw new Error(translateError(err || { message: `Falha ao consultar ${encodedId}` }));
      }
    }
  }

  validateWebhookSignature(req) {
    if (!this.webhookSecret) return true;

    const querySecret = req.query?.secret || req.headers['x-webhook-secret'] || '';
    if (querySecret && safeEqual(String(querySecret), this.webhookSecret)) {
      return true;
    }

    const sigHeader = req.headers['x-abacatepay-signature'] || req.headers['x-webhook-signature'] || '';
    if (sigHeader && req.rawBody) {
      const expectedHex = crypto.createHmac('sha256', this.webhookSecret).update(req.rawBody).digest('hex');
      const expectedB64 = crypto.createHmac('sha256', this.webhookSecret).update(req.rawBody).digest('base64');
      const cleanSig = String(sigHeader).replace(/^sha256=/i, '').trim();
      if (safeEqual(cleanSig, expectedHex) || safeEqual(cleanSig, expectedB64)) {
        return true;
      }
    }

    return false;
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const inner = body.data?.pixQrCode || body.data?.transparent || body.data || body;
    const externalId = String(
      inner.id ||
        inner.pixId ||
        body.id ||
        body.transaction_id ||
        inner.metadata?.orderId ||
        ''
    );

    if (!externalId) {
      return null;
    }

    const eventName = String(body.event || body.type || inner.status || '').toLowerCase();

    try {
      const remote = await this.checkStatus(externalId);
      if (remote.status === 'PENDING' && (eventName.includes('paid') || eventName.includes('completed') || eventName.includes('approved'))) {
        return { ...remote, status: 'PAID' };
      }
      return remote;
    } catch {
      const formatted = this.formatTransactionData(inner, externalId);
      if (formatted.status === 'PENDING' && (eventName.includes('paid') || eventName.includes('completed') || eventName.includes('approved'))) {
        formatted.status = 'PAID';
      }
      return formatted;
    }
  }

  formatTransactionData(data, fallbackId = '') {
    const payer = data.payer || data.customer || {};
    const rawAmount = data.amount ?? data.value ?? 0;
    const amountCents = Number(rawAmount) > 0 ? Math.round(Number(rawAmount)) : 0;

    return {
      gateway: this.name,
      external_id: String(data.id || data.pixId || fallbackId),
      txid: data.txid || data.endToEndId || String(data.id || fallbackId),
      end_to_end_id: data.endToEndId || data.end_to_end_id || data.e2eId || null,
      status: this.normalizeStatus(data.status),
      amount_cents: amountCents,
      payer_name: data.payerName || payer.name || payer.fullName || null,
      payer_document: data.payerDocument || payer.taxId || payer.document || payer.cpfCnpj || null,
      payer_bank: data.payerBank || payer.bankName || null,
      paid_at: data.paidAt || data.paid_at || data.updatedAt || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.apiKey) {
      return { ok: false, message: 'API Key da AbacatePay nao preenchida.' };
    }
    try {
      const res = await axios.get(`${this.baseUrl}/v2/transparents/check`, {
        params: { id: 'ping_check' },
        headers: this.getHeaders(),
        timeout: 10000,
        validateStatus: () => true,
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `API Key rejeitada pela AbacatePay (HTTP ${res.status}).` };
      }
      return { ok: true, message: `Conexao validada com AbacatePay (HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, message: `Falha de rede AbacatePay: ${translateError(err)}` };
    }
  }
}

module.exports = AbacatePayGateway;