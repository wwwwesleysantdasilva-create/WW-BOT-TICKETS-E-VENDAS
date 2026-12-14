const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');

class MercadoPagoGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('mercadopago', credentials);
    this.baseUrl = 'https://api.mercadopago.com';
    this.accessToken = credentials.access_token || credentials.token || '';
    this.defaultEmail = credentials.default_payer_email || 'cliente@loja.com';
  }

  getHeaders(idempotencyKey = null) {
    const headers = {
      Authorization: `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
    };
    if (idempotencyKey) {
      headers['X-Idempotency-Key'] = idempotencyKey;
    }
    return headers;
  }

  async createCharge({ orderId, amountCents, description, customerEmail, expirationMinutes = 15 }) {
    if (!this.accessToken) {
      throw new Error('Access Token do Mercado Pago nao configurado.');
    }

    const expiresAt = new Date(Date.now() + expirationMinutes * 60 * 1000).toISOString();
    const payload = {
      transaction_amount: Number((Number(amountCents) / 100).toFixed(2)),
      description: String(description || `Pedido ${orderId}`).slice(0, 200),
      payment_method_id: 'pix',
      external_reference: orderId,
      date_of_expiration: expiresAt,
      payer: {
        email: customerEmail || this.defaultEmail,
      },
    };

    if (env.publicBaseUrl) {
      payload.notification_url = `${env.publicBaseUrl}/webhooks/mercadopago?secret=${encodeURIComponent(env.webhookSecret)}`;
    }

    const { data } = await axios.post(`${this.baseUrl}/v1/payments`, payload, {
      headers: this.getHeaders(`${orderId}-${crypto.randomUUID()}`),
      timeout: 15000,
    });

    const txData = data.point_of_interaction?.transaction_data || {};
    const copyPaste = txData.qr_code || '';
    const externalId = String(data.id || '');

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada do Mercado Pago para ${orderId}`);
    }

    return {
      gateway: this.name,
      external_id: externalId,
      txid: txData.transaction_id || externalId,
      pix_copy_paste: copyPaste,
      raw: data,
    };
  }

  async checkStatus(externalId) {
    if (!this.accessToken) {
      throw new Error('Access Token do Mercado Pago nao configurado.');
    }

    const { data } = await axios.get(`${this.baseUrl}/v1/payments/${encodeURIComponent(externalId)}`, {
      headers: this.getHeaders(),
      timeout: 15000,
    });

    return this.formatPaymentData(data);
  }

  validateWebhookSignature(req) {
    const provided = req.query?.secret || '';
    if (!env.webhookSecret) return true;
    return safeEqual(provided, env.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const paymentId =
      body.data?.id ||
      req.query?.['data.id'] ||
      req.query?.id ||
      (body.topic === 'payment' ? body.resource : null);

    if (!paymentId) return null;
    return this.checkStatus(String(paymentId));
  }

  formatPaymentData(data) {
    const payer = data.payer || {};
    const fullName = [payer.first_name, payer.last_name].filter(Boolean).join(' ').trim();
    const bankInfo = data.point_of_interaction?.transaction_data?.bank_info?.payer || {};
    const txData = data.point_of_interaction?.transaction_data || {};

    return {
      gateway: this.name,
      external_id: String(data.id),
      txid: txData.transaction_id || String(data.id),
      end_to_end_id: txData.e2e_id || data.transaction_details?.financial_institution || null,
      status: this.normalizeStatus(data.status),
      amount_cents: Math.round(Number(data.transaction_amount || 0) * 100),
      payer_name: bankInfo.long_name || fullName || payer.email || null,
      payer_document: bankInfo.identification?.number || payer.identification?.number || null,
      payer_bank: bankInfo.branch || data.payment_method_id || 'Mercado Pago Pix',
      paid_at: data.date_approved || data.date_last_updated || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.accessToken) {
      return { ok: false, message: 'Access Token do Mercado Pago nao preenchido.' };
    }
    try {
      const { data } = await axios.get(`${this.baseUrl}/users/me`, {
        headers: this.getHeaders(),
        timeout: 10000,
      });
      return {
        ok: true,
        message: `Conectado ao Mercado Pago (Conta: ${data.nickname || data.email || data.id}).`,
      };
    } catch (err) {
      const status = err.response?.status || 'ERRO';
      return { ok: false, message: `Falha Mercado Pago (${status}): ${err.message}` };
    }
  }
}

module.exports = MercadoPagoGateway;
