const { getDb, getSetting, setSetting } = require('../database/db');
const { encryptObject, decryptObject } = require('../utils/crypto');
const PushinPayGateway = require('./pushinpay');
const MercadoPagoGateway = require('./mercadopago');
const EfiGateway = require('./efi');
const AsaasGateway = require('./asaas');
const AbacatePayGateway = require('./abacatepay');
const PagBankGateway = require('./pagbank');
const WooviGateway = require('./woovi');
const InterGateway = require('./inter');

const GATEWAY_CLASSES = {
  pushinpay: PushinPayGateway,
  mercadopago: MercadoPagoGateway,
  efi: EfiGateway,
  asaas: AsaasGateway,
  abacatepay: AbacatePayGateway,
  pagbank: PagBankGateway,
  woovi: WooviGateway,
  inter: InterGateway,
};

const GATEWAY_LABELS = {
  pushinpay: 'PushinPay',
  mercadopago: 'Mercado Pago',
  efi: 'Efí Bank (Gerencianet)',
  asaas: 'Asaas',
  abacatepay: 'AbacatePay',
  pagbank: 'PagBank',
  woovi: 'Woovi (OpenPix)',
  inter: 'Banco Inter (PJ)',
};

function getSupportedGateways() {
  return Object.keys(GATEWAY_CLASSES);
}

function getGatewayLabel(name) {
  return GATEWAY_LABELS[name] || name || 'Nenhum';
}

function saveGatewayCredentials(gatewayName, credentialsObj, isEnabled = true) {
  if (!GATEWAY_CLASSES[gatewayName]) {
    throw new Error(`Gateway nao suportado: ${gatewayName}`);
  }
  const db = getDb();
  const encrypted = encryptObject(credentialsObj);
  db.prepare(
    `INSERT INTO gateway_configs (gateway_name, encrypted_credentials, is_enabled, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(gateway_name) DO UPDATE SET
       encrypted_credentials = excluded.encrypted_credentials,
       is_enabled = excluded.is_enabled,
       updated_at = datetime('now')`
  ).run(gatewayName, encrypted, isEnabled ? 1 : 0);
}

function getGatewayCredentials(gatewayName) {
  const db = getDb();
  const row = db
    .prepare('SELECT encrypted_credentials, is_enabled FROM gateway_configs WHERE gateway_name = ?')
    .get(gatewayName);
  if (!row) return null;
  try {
    return {
      credentials: decryptObject(row.encrypted_credentials),
      isEnabled: Boolean(row.is_enabled),
    };
  } catch (err) {
    console.error(`[GATEWAY] Erro ao descriptografar credenciais de ${gatewayName}:`, err.message);
    return null;
  }
}

function listConfiguredGateways() {
  const db = getDb();
  const rows = db.prepare('SELECT gateway_name, is_enabled, updated_at FROM gateway_configs').all();
  const map = new Map(rows.map((r) => [r.gateway_name, r]));

  return getSupportedGateways().map((name) => {
    const row = map.get(name);
    return {
      name,
      label: getGatewayLabel(name),
      configured: Boolean(row),
      enabled: row ? Boolean(row.is_enabled) : false,
      updatedAt: row?.updated_at || null,
    };
  });
}

function getGatewayInstance(gatewayName) {
  const Cls = GATEWAY_CLASSES[gatewayName];
  if (!Cls) {
    throw new Error(`Gateway desconhecido: ${gatewayName}`);
  }
  const saved = getGatewayCredentials(gatewayName);
  if (!saved || !saved.credentials) {
    throw new Error(`Credenciais do gateway ${getGatewayLabel(gatewayName)} nao configuradas.`);
  }
  return new Cls(saved.credentials);
}

function getActiveGatewayName() {
  return getSetting('active_gateway', 'pushinpay');
}

function getFallbackGatewayName() {
  return getSetting('fallback_gateway', '');
}

function setActiveGateway(name) {
  if (!GATEWAY_CLASSES[name]) throw new Error(`Gateway invalido: ${name}`);
  setSetting('active_gateway', name);
}

function setFallbackGateway(name) {
  if (name && !GATEWAY_CLASSES[name]) throw new Error(`Gateway fallback invalido: ${name}`);
  setSetting('fallback_gateway', name || '');
}

async function createChargeWithFallback(chargeParams) {
  const primaryName = getActiveGatewayName();
  const fallbackName = getFallbackGatewayName();

  try {
    const primary = getGatewayInstance(primaryName);
    const result = await primary.createCharge(chargeParams);
    return { ...result, usedFallback: false };
  } catch (primaryErr) {
    console.error(`[GATEWAY] Falha no gateway principal (${primaryName}):`, primaryErr.message);

    if (fallbackName && fallbackName !== primaryName) {
      try {
        const fallback = getGatewayInstance(fallbackName);
        const result = await fallback.createCharge(chargeParams);
        return { ...result, usedFallback: true, primaryError: primaryErr.message };
      } catch (fallbackErr) {
        console.error(`[GATEWAY] Falha tambem no fallback (${fallbackName}):`, fallbackErr.message);
        throw new Error(
          `Gateway principal (${getGatewayLabel(primaryName)}) e fallback (${getGatewayLabel(fallbackName)}) falharam.`
        );
      }
    }

    throw primaryErr;
  }
}

async function checkOrderStatus(gatewayName, externalId, order = null) {
  const instance = getGatewayInstance(gatewayName);
  return instance.checkStatus(externalId, order);
}

async function testGatewayConnection(gatewayName) {
  try {
    const instance = getGatewayInstance(gatewayName);
    return await instance.testConnection();
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

module.exports = {
  getSupportedGateways,
  getGatewayLabel,
  saveGatewayCredentials,
  getGatewayCredentials,
  listConfiguredGateways,
  getGatewayInstance,
  getActiveGatewayName,
  getFallbackGatewayName,
  setActiveGateway,
  setFallbackGateway,
  createChargeWithFallback,
  checkOrderStatus,
  testGatewayConnection,
};