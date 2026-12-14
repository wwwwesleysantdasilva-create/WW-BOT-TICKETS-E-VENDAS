class BaseGateway {
  constructor(name, credentials = {}) {
    this.name = name;
    this.credentials = credentials;
  }

  normalizeStatus(raw) {
    const status = String(raw || '').toLowerCase().trim();
    if (['paid', 'approved', 'concluida', 'confirmed', 'received', 'completed', 'settled'].includes(status)) {
      return 'PAID';
    }
    if (['expired', 'cancelled', 'canceled', 'rejected', 'refunded', 'removida_pelo_usuario_recebedor'].includes(status)) {
      return 'EXPIRED';
    }
    return 'PENDING';
  }

  async createCharge(_params) {
    throw new Error(`Metodo createCharge nao implementado no gateway ${this.name}`);
  }

  async checkStatus(_externalId, _order) {
    throw new Error(`Metodo checkStatus nao implementado no gateway ${this.name}`);
  }

  async parseWebhook(_req) {
    throw new Error(`Metodo parseWebhook nao implementado no gateway ${this.name}`);
  }

  validateWebhookSignature(_req) {
    return true;
  }

  async testConnection() {
    throw new Error(`Metodo testConnection nao implementado no gateway ${this.name}`);
  }
}

module.exports = BaseGateway;
