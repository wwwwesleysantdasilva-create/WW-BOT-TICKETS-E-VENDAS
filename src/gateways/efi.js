const https = require('https');
const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./baseGateway');
const { env } = require('../config/env');
const { safeEqual } = require('../utils/crypto');

class EfiGateway extends BaseGateway {
  constructor(credentials = {}) {
    super('efi', credentials);
    this.sandbox = Boolean(credentials.sandbox);
    this.baseUrl = this.sandbox
      ? 'https://pix-h.api.efipay.com.br'
      : 'https://pix.api.efipay.com.br';
    this.clientId = credentials.client_id || '';
    this.clientSecret = credentials.client_secret || '';
    this.pixKey = credentials.pix_key || '';
    this.certP12Base64 = credentials.cert_p12_base64 || '';
    this.certPassphrase = credentials.cert_passphrase || '';
    this.cachedToken = null;
    this.tokenExpiresAt = 0;
  }

  buildHttpsAgent() {
    if (!this.certP12Base64) {
      throw new Error('Certificado P12 em Base64 da Efi Bank nao configurado.');
    }
    const pfxBuffer = Buffer.from(this.certP12Base64, 'base64');
    return new https.Agent({
      pfx: pfxBuffer,
      passphrase: this.certPassphrase,
    });
  }

  async getAccessToken() {
    if (this.cachedToken && Date.now() < this.tokenExpiresAt - 30000) {
      return this.cachedToken;
    }
    if (!this.clientId || !this.clientSecret) {
      throw new Error('Client ID ou Client Secret da Efi Bank nao configurados.');
    }

    const auth = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const agent = this.buildHttpsAgent();

    const { data } = await axios.post(
      `${this.baseUrl}/oauth/token`,
      { grant_type: 'client_credentials' },
      {
        httpsAgent: agent,
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      }
    );

    this.cachedToken = data.access_token;
    this.tokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    return this.cachedToken;
  }

  async createCharge({ orderId, amountCents, description, expirationMinutes = 15 }) {
    if (!this.pixKey) {
      throw new Error('Chave Pix da Efi Bank nao configurada.');
    }

    const token = await this.getAccessToken();
    const agent = this.buildHttpsAgent();
    const txid = crypto.randomBytes(16).toString('hex');

    const body = {
      calendario: {
        expiracao: Math.max(300, Number(expirationMinutes) * 60),
      },
      valor: {
        original: (Number(amountCents) / 100).toFixed(2),
      },
      chave: this.pixKey,
      solicitacaoPagador: String(description || `Pedido ${orderId}`).slice(0, 140),
    };

    const { data } = await axios.put(`${this.baseUrl}/v2/cob/${txid}`, body, {
      httpsAgent: agent,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      timeout: 15000,
    });

    let copyPaste = data.pixCopiaECola || '';
    if (!copyPaste && data.loc?.id) {
      const qrRes = await axios.get(`${this.baseUrl}/v2/loc/${data.loc.id}/qrcode`, {
        httpsAgent: agent,
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15000,
      });
      copyPaste = qrRes.data?.qrcode || '';
    }

    if (!copyPaste) {
      throw new Error(`Nao foi possivel obter Pix Copia e Cola da Efi Bank para ${orderId}`);
    }

    return {
      gateway: this.name,
      external_id: txid,
      txid,
      pix_copy_paste: copyPaste,
      raw: data,
    };
  }

  async checkStatus(externalId) {
    const token = await this.getAccessToken();
    const agent = this.buildHttpsAgent();

    const { data } = await axios.get(`${this.baseUrl}/v2/cob/${encodeURIComponent(externalId)}`, {
      httpsAgent: agent,
      headers: { Authorization: `Bearer ${token}` },
      timeout: 15000,
    });

    const pixPayment = Array.isArray(data.pix) && data.pix.length > 0 ? data.pix[0] : null;
    const pagador = pixPayment?.pagador || data.devedor || {};

    return {
      gateway: this.name,
      external_id: data.txid || externalId,
      txid: data.txid || externalId,
      end_to_end_id: pixPayment?.endToEndId || null,
      status: pixPayment ? 'PAID' : this.normalizeStatus(data.status),
      amount_cents: Math.round(Number(pixPayment?.valor || data.valor?.original || 0) * 100),
      payer_name: pagador.nome || null,
      payer_document: pagador.cpf || pagador.cnpj || null,
      payer_bank: pixPayment?.infoPagador || 'Pix Efi Bank',
      paid_at: pixPayment?.horario || new Date().toISOString(),
    };
  }

  validateWebhookSignature(req) {
    const provided = req.query?.secret || '';
    if (!env.webhookSecret) return true;
    return safeEqual(provided, env.webhookSecret);
  }

  async parseWebhook(req) {
    const body = req.body || {};
    const pixList = Array.isArray(body.pix) ? body.pix : [];
    if (pixList.length === 0) return null;

    const item = pixList[0];
    if (!item.txid) return null;

    try {
      return await this.checkStatus(item.txid);
    } catch {
      return {
        gateway: this.name,
        external_id: item.txid,
        txid: item.txid,
        end_to_end_id: item.endToEndId || null,
        status: 'PAID',
        amount_cents: Math.round(Number(item.valor || 0) * 100),
        payer_name: item.pagador?.nome || null,
        payer_document: item.pagador?.cpf || item.pagador?.cnpj || null,
        payer_bank: item.infoPagador || 'Pix Efi Bank',
        paid_at: item.horario || new Date().toISOString(),
      };
    }
  }

  async testConnection() {
    try {
      await this.getAccessToken();
      return { ok: true, message: 'Autenticacao OAuth2 + mTLS com Efi Bank validada.' };
    } catch (err) {
      return { ok: false, message: `Falha Efi Bank: ${err.message}` };
    }
  }
}

module.exports = EfiGateway;
