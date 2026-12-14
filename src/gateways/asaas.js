const axios = require('axios');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');

class AsaasGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('asaas', credentials);
    this.sandbox = Boolean(credentials.sandbox);
    this.baseUrl = this.sandbox
      ? 'https://sandbox.asaas.com/api/v3'
      : 'https://api.asaas.com/v3';
    this.apiKey = credentials.api_key || credentials.token || '';
    this.defaultCustomerId = credentials.default_customer_id || '';
  }

  getHeaders() {
    return {
      access_token: this.apiKey,
      'Content-Type': 'application/json',
    };
  }

  async resolveCustomerId(customerEmail, orderId) {
    if (this.defaultCustomerId) return this.defaultCustomerId;

    const { data } = await axios.post(
      `${this.baseUrl}/customers`,
      {
        name: `Cliente ${orderId}`,
        email: customerEmail || 'cliente@loja.com',
      },
      { headers: this.getHeaders(), timeout: 15000 }
    );
    return data.id;
  }

  async createCharge({ orderId, amountCents, description, customerEmail }) {
    if (!this.apiKey) {
      throw new Error('API Key do Asaas nao configurada.');
    }

    const customerId = await this.resolveCustomerId(customerEmail, orderId);
    const today = new Date().toISOString().slice(0, 10);

    const { data: payment } = await axios.post(
      `${this.baseUrl}/payments`,
      {
        customer: customerId,
        billingType: 'PIX',
        value: Number((Number(amountCents) / 100).toFixed(2)),
        dueDate: today,
        description: String(description || `Pedido ${orderId}`).slice(0, 255),
        externalReference: orderId,
      },
      { headers: this.getHeaders(), timeout: 15000 }
    );

    const { data: qr } = await axios.get(
      `${this.baseUrl}/payments/${encodeURIComponent(payment.id)}/pixQrCode`,
      { headers: this.getHeaders(), timeout: 15000 }
    );

    if (!qr.payload) {
      throw new Error(`Nao foi possivel gerar QR Code Pix no Asaas para ${orderId}`);
    }

    return {
      gateway: this.name,
      external_id: String(payment.id),
      txid: String(payment.id),
      pix_copy_paste: qr.payload,
      raw: { payment, qr },
    };
  }

  async checkStatus(externalId) {
    if (!this.apiKey) {
      throw new Error('API Key do Asaas nao configurada.');
    }

    const { data } = await axios.get(
      `${this.baseUrl}/payments/${encodeURIComponent(externalId)}`,
      { headers: this.getHeaders(), timeout: 15000 }
    );

    return this.formatPaymentData(data);
  }

  validateWebhookSignature(req) {
    const provided = req.query?.secret || req.headers['asaas-access-token'] || '';
    if (!env.webhookSecret) return true;
    return safeEqual(provided, env.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const payment = body.payment;
    if (!payment || !payment.id) return null;

    try {
      return await this.checkStatus(String(payment.id));
    } catch {
      return this.formatPaymentData(payment);
    }
  }

  formatPaymentData(data) {
    return {
      gateway: this.name,
      external_id: String(data.id),
      txid: data.pixTransaction || String(data.id),
      end_to_end_id: data.pixQrCodeId || data.transactionReceiptUrl || null,
      status: this.normalizeStatus(data.status),
      amount_cents: Math.round(Number(data.value || 0) * 100),
      payer_name: data.customerName || null,
      payer_document: data.customerCpfCnpj || null,
      payer_bank: 'Asaas Pix',
      paid_at: data.confirmedDate || data.paymentDate || new Date().toISOString(),
    };
  }

  async testConnection() {
    if (!this.apiKey) {
      return { ok: false, message: 'API Key do Asaas nao preenchida.' };
    }
    try {
      const { data } = await axios.get(`${this.baseUrl}/myAccount`, {
        headers: this.getHeaders(),
        timeout: 10000,
      });
      return {
        ok: true,
        message: `Conectado ao Asaas (Conta: ${data.name || data.email || 'OK'}).`,
      };
    } catch (err) {
      const status = err.response?.status || 'ERRO';
      return { ok: false, message: `Falha Asaas (${status}): ${err.message}` };
    }
  }
}

module.exports = AsaasGateway;
