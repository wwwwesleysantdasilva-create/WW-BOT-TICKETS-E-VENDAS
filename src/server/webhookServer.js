const express = require('express');
const { env } = require('../config/env');
const { getDb } = require('../database/db');
const gatewayManager = require('../gateways/gatewayManager');

let serverInstance = null;

function startWebhookServer({ client, onPaymentConfirmed }) {
  const app = express();

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(express.urlencoded({ extended: true }));

  app.get('/health', (_req, res) => {
    let dbOk = false;
    try {
      const db = getDb();
      db.prepare('SELECT 1').get();
      dbOk = true;
    } catch {
      dbOk = false;
    }

    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      botReady: Boolean(client?.isReady()),
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/webhooks/:gateway', async (req, res) => {
    const gatewayName = String(req.params.gateway || '').toLowerCase();

    if (!gatewayManager.getSupportedGateways().includes(gatewayName)) {
      return res.status(404).json({ error: 'Gateway nao suportado' });
    }

    let gateway;
    try {
      gateway = gatewayManager.getGatewayInstance(gatewayName);
    } catch (err) {
      console.warn(`[WEBHOOK] Gateway ${gatewayName} recebeu evento, mas nao esta configurado.`);
      return res.status(200).json({ ignored: true, reason: err.message });
    }

    if (!gateway.validateWebhookSignature(req)) {
      console.warn(`[WEBHOOK] Assinatura/secret invalido em /webhooks/${gatewayName}`);
      return res.status(401).json({ error: 'Assinatura invalida' });
    }

    // Responde rapido ao gateway e processa de forma assincrona segura
    res.status(200).json({ received: true });

    try {
      const paymentInfo = await gateway.parseWebhook(req);
      if (!paymentInfo || !paymentInfo.external_id) {
        return;
      }

      if (paymentInfo.status === 'PAID') {
        await onPaymentConfirmed(paymentInfo, 'WEBHOOK');
      }
    } catch (err) {
      console.error(`[WEBHOOK] Erro ao processar evento do gateway ${gatewayName}:`, err.message);
    }
  });

  serverInstance = app.listen(env.port, '0.0.0.0', () => {
    console.log(`[HTTP] Servidor de Webhooks e Healthcheck rodando na porta ${env.port}`);
  });

  return serverInstance;
}

function stopWebhookServer() {
  return new Promise((resolve) => {
    if (!serverInstance) return resolve();
    serverInstance.close(() => {
      serverInstance = null;
      resolve();
    });
  });
}

module.exports = {
  startWebhookServer,
  stopWebhookServer,
};