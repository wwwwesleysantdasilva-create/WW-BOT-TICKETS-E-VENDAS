const { getDb } = require('../database/db');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const { logEvent } = require('../modules/auditService');

let intervalHandle = null;
let isRunning = false;

async function runPaymentPollCycle(client) {
  if (isRunning) return;
  isRunning = true;

  try {
    const db = getDb();
    const pendingOrders = db
      .prepare("SELECT * FROM orders WHERE status = 'PENDING' AND external_id IS NOT NULL")
      .all();

    const now = Date.now();

    for (const order of pendingOrders) {
      try {
        // Verifica primeiro no gateway antes de expirar, evitando perder pagamento no ultimo segundo
        const check = await gatewayManager.checkOrderStatus(order.gateway, order.external_id, order);

        if (check.status === 'PAID') {
          await salesService.processConfirmedPayment(client, check, 'POLLING', async (deliveredOrder) => {
            await cartHandler.refreshProductPanel(client, deliveredOrder.product_id);
            cartHandler.scheduleCartAutoClose(client, deliveredOrder.order_id);
          });
          continue;
        }

        const expiredByTime = order.expires_at && new Date(order.expires_at).getTime() <= now;
        if (check.status === 'EXPIRED' || expiredByTime) {
          db.prepare("UPDATE orders SET status = 'EXPIRED' WHERE order_id = ? AND status = 'PENDING'").run(order.order_id);
          logEvent({
            eventType: 'ORDER_EXPIRED',
            discordId: order.discord_id,
            orderId: order.order_id,
            details: { gateway: order.gateway, externalId: order.external_id },
          });
          await cartHandler.finalizeAndCloseCartChannel(client, order.order_id, 'Pix expirado sem pagamento');
        }
      } catch (err) {
        console.warn(`[POLLER] Erro ao verificar pedido ${order.order_id}:`, err.message);
      }
    }
  } finally {
    isRunning = false;
  }
}

function startPaymentPoller(client, intervalMs = 20000) {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = setInterval(() => {
    runPaymentPollCycle(client).catch((err) => console.error('[POLLER] Erro geral:', err.message));
  }, intervalMs);
  console.log(`[JOB] Polling de seguranca Pix iniciado (${intervalMs / 1000}s).`);
}

function stopPaymentPoller() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  startPaymentPoller,
  stopPaymentPoller,
};
