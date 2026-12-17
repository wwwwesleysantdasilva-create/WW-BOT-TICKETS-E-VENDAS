const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');
const { translateError } = require('../utils/errorTranslator');

class WooviGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('woovi', credentials);
    const isSandbox =
      credentials.sandbox === true ||
      String(credentials.sandbox || '').toLowerCase() === 'true';

    this.isSandbox = isSandbox;
    this.baseUrl = (
      credentials.base_url ||
      (isSandbox ? 'https://api.woovi-sandbox.com' : 'https://api.woovi.com')
    ).replace(/\/+$/, '');
    this.appId = String(credentials.app_id || credentials.appId || credentials.token || '').trim();
    this.webhookSecret = String(credentials.webhook_secret || env.webhookSecret || '').trim();
  }

  getHeaders() {
    return {
      Authorization: this.appId,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  buildChargeResult(rawPayload, orderId, description) {
    const data = rawPayload || {};
    const charge = data.charge || data;
    const pixMethod = charge.paymentMethods?.pix || {};

    const externalId = String(
      charge.correlationID ||
        data.correlationID ||
        charge.identifier ||
        charge.transactionID ||
        orderId ||
        ''
    );
    const copyPaste =
      data.brCode ||
      charge.brCode ||
      pixMethod.brCode ||
      charge.qrCode ||
      '';

    if (!externalId || !copyPaste) {
      throw new Error(`Resposta inesperada da Woovi ao criar Pix para ${orderId}.`);
    }

    return {
      gateway: this.name,
      external_id: externalId,
      txid: charge.transactionID || pixMethod.txId || externalId,
      pix_copy_paste: copyPaste,
      raw: data,
      description,
    };
  }

  async createCharge({ orderId, amountCents, description, customerEmail, customerName, customerTaxId }) {
    if (!this.appId) {
      throw new Error('AppID da Woovi nao configurado.');
    }

    const amount = Math.round(Number(amountCents));
    const expiresIn = Math.max(300, Math.min(86400, Number(process.env.PIX_EXPIRATION_SECONDS || 900)));
    const safeDesc = String(description || `Pedido ${orderId}`).trim().slice(0, 140);

    const payload = {
      correlationID: String(orderId).trim(),
      value: amount,
      comment: safeDesc,
      expiresIn,
    };

    const cleanEmail = String(customerEmail || '').trim();
    const cleanName = String(customerName || '').trim();
    const cleanTaxId = String(customerTaxId || '').replace(/\D/g, '');

    if (cleanName || cleanEmail || cleanTaxId) {
      const customerObj = {
        name: (cleanName || 'Cliente Loja').slice(0, 100),
      };
      if (cleanEmail) customerObj.email = cleanEmail;
      if (cleanTaxId.length === 11 || cleanTaxId.length === 14) {
        customerObj.taxID = cleanTaxId;
      }
      payload.customer = customerObj;
    }

    try {
      const { data } = await axios.post(`${this.baseUrl}/api/v1/charge`, payload, {
        headers: this.getHeaders(),
        timeout: 15000,
      });
      return this.buildChargeResult(data, orderId, description);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  async checkStatus(externalId) {
    if (!this.appId) {
      throw new Error('AppID da Woovi nao configurado.');
    }

    try {
      const { data } = await axios.get(
        `${this.baseUrl}/api/v1/charge/${encodeURIComponent(String(externalId))}`,
        {
          headers: this.getHeaders(),
          timeout: 15000,
        }
      );
      return this.formatChargeData(data, externalId);
    } catch (err) {
      throw new Error(translateError(err));
    }
  }

  validateWebhookSignature(req) {
    if (!this.webhookSecret) return true;

    const querySecret = req.query?.secret || req.headers['x-webhook-secret'] || '';
    if (querySecret && safeEqual(String(querySecret), this.webhookSecret)) {
      return true;
    }

    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader) {
      const rawAuth = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (safeEqual(authHeader, this.webhookSecret) || safeEqual(rawAuth, this.webhookSecret)) {
        return true;
      }
    }

    const sigHeader = req.headers['x-webhook-signature'] || req.headers['x-openpix-signature'] || '';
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
    const eventName = String(body.event || body.evento || '').toLowerCase();

    if (eventName === 'teste_webhook') {
      return null;
    }

    const charge = body.charge || body.pix?.charge || null;
    const pix = body.pix || null;

    const externalId = String(
      charge?.correlationID ||
        body.correlationID ||
        charge?.identifier ||
        pix?.transactionID ||
        charge?.transactionID ||
        ''
    );

    if (!externalId) {
      return null;
    }

    const isPaidEvent =
      eventName.includes('charge_completed') ||
      eventName.includes('transaction_received') ||
      eventName.includes('paid');

    const localData = this.formatChargeData({ charge: charge || {}, pix }, externalId, pix);

    try {
      const remote = await this.checkStatus(externalId);
      const merged = {
        ...remote,
        txid: remote.txid || localData.txid,
        end_to_end_id: remote.end_to_end_id || localData.end_to_end_id,
        payer_name: remote.payer_name || localData.payer_name,
        payer_document: remote.payer_document || localData.payer_document,
        payer_bank: remote.payer_bank || localData.payer_bank,
        amount_cents: remote.amount_cents || localData.amount_cents,
      };
      if (merged.status === 'PENDING' && isPaidEvent) {
        merged.status = 'PAID';
      }
      return merged;
    } catch {
      if (localData.status === 'PENDING' && isPaidEvent) {
        localData.status = 'PAID';
      }
      return localData;
    }
  }

  formatChargeData(rawPayload, fallbackId = '', extraPix = null) {
    const data = rawPayload || {};
    const charge = data.charge || data;
    const pixMethod = charge.paymentMethods?.pix || {};
    const pixObj = extraPix || data.pix || charge.pix || {};
    const payer = pixObj.payer || charge.payer || {};
    const customer = charge.customer || {};

    const rawTax =
      payer.taxID?.taxID ??
      payer.taxID ??
      payer.document ??
      customer.taxID?.taxID ??
      customer.taxID ??
      null;
    const payerDocument =
      typeof rawTax === 'string' || typeof rawTax === 'number' ? String(rawTax) : null;

    const rawBank = payer.bank?.name || payer.bank || payer.bankName || payer.ispb || pixObj.ispb || null;
    const payerBank = typeof rawBank === 'string' || typeof rawBank === 'number' ? String(rawBank) : null;

    const rawAmount = pixObj.value ?? charge.value ?? 0;
    const amountCents = Number(rawAmount) > 0 ? Math.round(Number(rawAmount)) : 0;

    return {
      gateway: this.name,
      external_id: String(charge.correlationID || charge.identifier || fallbackId),
      txid: charge.transactionID || pixObj.transactionID || pixMethod.txId || String(charge.correlationID || fallbackId),
      end_to_end_id: pixObj.endToEndId || charge.endToEndId || pixMethod.endToEndId || null,
      status: this.normalizeStatus(charge.status || pixObj.status),
      amount_cents: amountCents,
      payer_name: payer.name || customer.name || null,
      payer_document: payerDocument,
      payer_bank: payerBank,
      paid_at: charge.paidAt || pixObj.time || charge.updatedAt || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.appId) {
      return { ok: false, message: 'AppID da Woovi nao preenchido.' };
    }
    try {
      const res = await axios.get(`${this.baseUrl}/api/v1/charge`, {
        params: { limit: 1 },
        headers: this.getHeaders(),
        timeout: 10000,
        validateStatus: () => true,
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `AppID rejeitado pela Woovi (HTTP ${res.status}).` };
      }
      if (res.status >= 500) {
        return { ok: false, message: `Instabilidade na API da Woovi (HTTP ${res.status}).` };
      }
      const modeLabel = this.isSandbox ? 'Sandbox' : 'Producao';
      return { ok: true, message: `Conexao validada com Woovi (${modeLabel}, HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, message: `Falha de rede Woovi: ${translateError(err)}` };
    }
  }
}

module.exports = WooviGateway;