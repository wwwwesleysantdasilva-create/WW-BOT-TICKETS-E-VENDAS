const axios = require('axios');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');
const { translateError } = require('../utils/errorTranslator');

class PushinPayGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('pushinpay', credentials);
    this.baseUrl = (credentials.base_url || 'https://api.pushinpay.com.br/api').replace(/\/+$/, '');
    this.token = credentials.token || '';
  }

  getHeaders() {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  buildChargeResult(data, orderId, description) {
    const externalId = String(data.id || data.txid || '');
    const copyPaste = data.qr_code || data.emv || '';

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada da PushinPay ao criar Pix para ${orderId}.`);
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

  async createCharge({ orderId, amountCents, description }) {
    if (!this.token) {
      throw new Error('Token PushinPay nao configurado.');
    }

    const payload = {
      value: Math.round(Number(amountCents)),
    };

    const rawBaseUrl = String(env.publicBaseUrl || '').trim().replace(/\/+$/, '');
    let hasWebhookUrl = false;

    if (rawBaseUrl) {
      const normalizedBase = /^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : `https://${rawBaseUrl}`;
      const secretParam = env.webhookSecret ? `?secret=${encodeURIComponent(env.webhookSecret)}` : '';
      payload.webhook_url = `${normalizedBase}/webhooks/pushinpay${secretParam}`;
      hasWebhookUrl = true;
    }

    try {
      const { data } = await axios.post(`${this.baseUrl}/pix/cashIn`, payload, {
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.buildChargeResult(data, orderId, description);
    } catch (err) {
      if (err?.response?.status === 422 && hasWebhookUrl) {
        try {
          const { data } = await axios.post(
            `${this.baseUrl}/pix/cashIn`,
            { value: payload.value },
            { headers: this.getHeaders(), timeout: 15000 }
          );
          return this.buildChargeResult(data, orderId, description);
        } catch (retryErr) {
          throw new Error(translateError(retryErr));
        }
      }
      throw new Error(translateError(err));
    }
  }

  async checkStatus(externalId) {
    if (!this.token) {
      throw new Error('Token PushinPay nao configurado.');
    }

    try {
      const { data } = await axios.get(`${this.baseUrl}/transactions/${encodeURIComponent(externalId)}`, {
        headers: this.getHeaders(),
        timeout: 15000,
      });

      return this.formatTransactionData(data, externalId);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  validateWebhookSignature(req) {
    const provided = req.query?.secret || req.headers['x-webhook-secret'] || '';
    if (!env.webhookSecret) return true;
    return safeEqual(provided, env.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const externalId = String(body.id || body.transaction_id || body.data?.id || '');
    if (!externalId) {
      return null;
    }

    try {
      return await this.checkStatus(externalId);
    } catch {
      return this.formatTransactionData(body.data || body, externalId);
    }
  }

  formatTransactionData(data, fallbackId = '') {
    const payer = data.payer || data.end_to_end?.payer || {};
    const rawAmount = data.value ?? data.amount ?? 0;
    const amountCents = Number(rawAmount) > 0 ? Math.round(Number(rawAmount)) : 0;

    return {
      gateway: this.name,
      external_id: String(data.id || fallbackId),
      txid: data.txid || String(data.id || fallbackId),
      end_to_end_id: data.end_to_end_id || data.endToEndId || data.e2e_id || null,
      status: this.normalizeStatus(data.status),
      amount_cents: amountCents,
      payer_name: data.payer_name || payer.name || null,
      payer_document: data.payer_national_registration || data.payer_document || payer.document || payer.cpf || null,
      payer_bank: data.payer_bank || payer.bank_name || payer.ispb || null,
      paid_at: data.paid_at || data.updated_at || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.token) {
      return { ok: false, message: 'Token PushinPay nao preenchido.' };
    }
    try {
      const res = await axios.get(`${this.baseUrl}/transactions/test-connection-check`, {
        headers: this.getHeaders(),
        timeout: 10000,
        validateStatus: () => true,
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `Token rejeitado pela PushinPay (HTTP ${res.status}).` };
      }
      return { ok: true, message: `Conexao validada com PushinPay (HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, message: `Falha de rede PushinPay: ${translateError(err)}` };
    }
  }
}

module.exports = PushinPayGateway;