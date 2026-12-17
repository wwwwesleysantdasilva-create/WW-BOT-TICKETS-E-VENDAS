const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');
const { translateError } = require('../utils/errorTranslator');

class PagBankGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('pagbank', credentials);
    const isSandbox =
      credentials.sandbox === true ||
      String(credentials.sandbox || '').toLowerCase() === 'true';

    this.isSandbox = isSandbox;
    this.baseUrl = (
      credentials.base_url ||
      (isSandbox ? 'https://sandbox.api.pagseguro.com' : 'https://api.pagseguro.com')
    ).replace(/\/+$/, '');
    this.token = String(credentials.token || credentials.access_token || '').trim();
    this.defaultEmail = String(credentials.default_payer_email || 'cliente@loja.com').trim();
    this.defaultTaxId = String(credentials.default_payer_tax_id || '').replace(/\D/g, '');
  }

  getHeaders() {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  buildWebhookUrl() {
    const rawBaseUrl = String(env.publicBaseUrl || '').trim().replace(/\/+$/, '');
    if (!rawBaseUrl) return null;
    const normalizedBase = /^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : `https://${rawBaseUrl}`;
    const secretParam = env.webhookSecret ? `?secret=${encodeURIComponent(env.webhookSecret)}` : '';
    return `${normalizedBase}/webhooks/pagbank${secretParam}`;
  }

  buildExpirationIso(seconds) {
    const ms = Date.now() + Math.max(120, Math.min(86400, Number(seconds || 900))) * 1000;
    const d = new Date(ms);
    return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  buildChargeResult(data, orderId, description) {
    const externalId = String(data.id || '');
    const qrObj = Array.isArray(data.qr_codes) ? data.qr_codes[0] : null;
    const copyPaste = qrObj?.text || data.qr_code || '';

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada do PagBank ao criar Pix para ${orderId}.`);
    }

    return {
      gateway: this.name,
      external_id: externalId,
      txid: qrObj?.id || externalId,
      pix_copy_paste: copyPaste,
      raw: data,
      description,
    };
  }

  async createCharge({ orderId, amountCents, description, customerEmail, customerName, customerTaxId }) {
    if (!this.token) {
      throw new Error('Token do PagBank nao configurado.');
    }

    const taxId = String(customerTaxId || this.defaultTaxId || '').replace(/\D/g, '');
    if (taxId.length !== 11 && taxId.length !== 14) {
      throw new Error(
        'PagBank exige um CPF/CNPJ padrao nas credenciais (campo CPF/CNPJ padrao) para gerar pedidos Pix.'
      );
    }

    const amount = Math.round(Number(amountCents));
    const expiresSec = Number(process.env.PIX_EXPIRATION_SECONDS || 900);
    const webhookUrl = this.buildWebhookUrl();
    const safeName = String(customerName || 'Cliente Loja').trim().slice(0, 120) || 'Cliente Loja';
    const safeEmail = String(customerEmail || this.defaultEmail || 'cliente@loja.com').trim();
    const safeDesc = String(description || `Pedido ${orderId}`).trim().slice(0, 64);

    const payload = {
      reference_id: String(orderId),
      customer: {
        name: safeName,
        email: safeEmail,
        tax_id: taxId,
      },
      items: [
        {
          reference_id: String(orderId),
          name: safeDesc,
          quantity: 1,
          unit_amount: amount,
        },
      ],
      qr_codes: [
        {
          amount: {
            value: amount,
          },
          expiration_date: this.buildExpirationIso(expiresSec),
        },
      ],
      ...(webhookUrl ? { notification_urls: [webhookUrl] } : {}),
    };

    try {
      const { data } = await axios.post(`${this.baseUrl}/orders`, payload, {
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.buildChargeResult(data, orderId, description);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  async checkStatus(externalId) {
    if (!this.token) {
      throw new Error('Token do PagBank nao configurado.');
    }

    try {
      const { data } = await axios.get(`${this.baseUrl}/orders/${encodeURIComponent(String(externalId))}`, {
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.formatOrderData(data, externalId);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  validateWebhookSignature(req) {
    const authHeader = req.headers['x-authenticity-token'] || '';
    if (authHeader && this.token && req.rawBody) {
      const expected = crypto
        .createHash('sha256')
        .update(`${this.token}-${req.rawBody}`)
        .digest('hex');
      if (safeEqual(String(authHeader).toLowerCase(), expected.toLowerCase())) {
        return true;
      }
    }

    const provided = req.query?.secret || req.headers['x-webhook-secret'] || '';
    if (!env.webhookSecret) return true;
    return safeEqual(String(provided), env.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const externalId = String(body.id || body.order_id || body.data?.id || '');
    if (!externalId) {
      return null;
    }

    try {
      return await this.checkStatus(externalId);
    } catch {
      return this.formatOrderData(body.data || body, externalId);
    }
  }

  formatOrderData(data, fallbackId = '') {
    const charges = Array.isArray(data.charges) ? data.charges : [];
    const paidCharge = charges.find((c) => this.normalizeStatus(c.status) === 'PAID');
    const mainCharge = paidCharge || charges[0] || null;
    const qrObj = Array.isArray(data.qr_codes) ? data.qr_codes[0] : null;

    let rawStatus = mainCharge?.status || data.status || 'PENDING';
    if (!mainCharge && qrObj?.expiration_date) {
      const expMs = Date.parse(qrObj.expiration_date);
      if (Number.isFinite(expMs) && Date.now() > expMs) {
        rawStatus = 'EXPIRED';
      }
    }

    const pixInfo = mainCharge?.payment_method?.pix || {};
    const holder = pixInfo.holder || mainCharge?.payment_method?.holder || data.customer || {};
    const rawAmount = mainCharge?.amount?.value ?? qrObj?.amount?.value ?? 0;
    const amountCents = Number(rawAmount) > 0 ? Math.round(Number(rawAmount)) : 0;

    return {
      gateway: this.name,
      external_id: String(data.id || fallbackId),
      txid: qrObj?.id || mainCharge?.id || String(data.id || fallbackId),
      end_to_end_id:
        pixInfo.end_to_end_id ||
        mainCharge?.payment_response?.reference ||
        mainCharge?.reference_id ||
        null,
      status: this.normalizeStatus(rawStatus),
      amount_cents: amountCents,
      payer_name: holder.name || null,
      payer_document: holder.tax_id || null,
      payer_bank: pixInfo.bank?.name || pixInfo.ispb || null,
      paid_at: mainCharge?.paid_at || mainCharge?.created_at || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.token) {
      return { ok: false, message: 'Token do PagBank nao preenchido.' };
    }
    try {
      const res = await axios.get(`${this.baseUrl}/orders/ORDE_TEST_CONNECTION_CHECK`, {
        headers: this.getHeaders(),
        timeout: 10000,
        validateStatus: () => true,
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `Token rejeitado pelo PagBank (HTTP ${res.status}).` };
      }
      const modeLabel = this.isSandbox ? 'Sandbox' : 'Producao';
      return { ok: true, message: `Conexao validada com PagBank (${modeLabel}, HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, message: `Falha de rede PagBank: ${translateError(err)}` };
    }
  }
}

module.exports = PagBankGateway;