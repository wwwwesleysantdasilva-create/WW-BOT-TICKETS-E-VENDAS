const BASE_EMOJIS = {
  // Vitrine, pedidos, carrinho e estoque
  order: '<:pedidoouadicionar:1582186074254352444>',
  delivered: '<:pedidoentregue:1582187978262843422>',
  autoDelivery: '<:package1:1571125254733041725>',
  price: '<:creditcard:1577014459505975296>',
  cart: '<:carrinho:1571124624417095740>',
  stock: '<:package1:1571125254733041725>',
  preview: '<:globe:1571125026738937916>',
  bullet: '<:emoji_115:1577166290739667077>',
  plus: '<:mais:1582405252563603526>',
  add: '<:mais:1582405252563603526>',
  minus: '<:menos:1582405310323236905>',
  verified: '<:v_:1543470056304807938>',
  verify: '<:v_:1543470056304807938>',
  publish: '<:v_:1543470056304807938>',
  edit: '<:lapis:1582899627244523620>',
  cancel: '<:x_:1582929244214792396>',
  star: '<:75645star:1530945292667715666>',
  qrcode: '<:imp_qrcode:1539084258805551194>',
  copy: '<:copiar:1582434671739015299>',
  loading: '<a:loading:1562856824267472906>',
  awaiting: '<a:greenfallens:1582383559342161940>',
  deliveryStatusGrid:
    '<:ea1:1570972841480814623><:ea2:1570973500292866111><:ea3:1570973790853398541><:ea4:1570973649618477066><:ea5:1570973947946598520><:ea6:1570974066808979466><:ea7:1570974186896232488><:ea8:1570974244685348884>',

  // Formas de pagamento
  pix: '<:pix:1582182496005652562>',
  pixWhite: '<:pixbranco:1582192664453976244>',
  card: '<:creditcard:1577014459505975296>',
  binance: '<:binance:1582190558665773066>',
  paypal: '<:paypal:1582190397902553198>',

  // Botões e menus do painel administrativo
  gateways: '<:pixbranco:1582192664453976244>',
  store: '<:1398472286310367282:1530944535876862165>',
  coupons: '<:cupom:1582193252205858989>',
  tickets: '<:suporte_emoji:1558760623582478437>',
  roles: '<:coroa_StorM:1530945478185980044>',
  members: '<:gratian_membros:1582748448258523167>',
  chats: '<:chats:1582772657420771370>',
  image: '<:image:1582772819555524688>',
  shield: '<:escudo:1473536744954662965>',
  scan: '<:lupa_Ghost:1457210126573244579>',
  config: '<:configuracao:1571125536418299965>',
  back: '<:voltar:1582733673378218055>',
  mod: '<:martelo_StorM:1530945837046435850>',

  // Gerais / status / auditoria / navegação
  check: '<:v_:1543470056304807938>',
  checkAlt: '<:Correto:1571738159694225459>',
  error: '<:x_:1582929244214792396>',
  warn: '<:warn:1539069654922952774>',
  gatewayRules: '<:Regras_de_gateways:1562230450683117568>',
  payments: '<:Pagamentos:1571124390328803341>',
  products: '<:Produtos:1571124465985781771>',
  notify: '<:Eclipse_notify:1558768524443521024>',
  audit: '<:Auditoria:1571124517693300852>',
  calendar: '<:calendario:1571124687273070622>',
  dislike: '<:disslike:1571666601688965140>',
  like: '<:like:1571666542649802772>',
  globe: '<:globe:1571125026738937916>',
  clock: '<:n_relogio:1571124790289244231>',
  clockAlt: '<:relogio_StorM:1531049138291216414>',
  question: '<:question:1539069811449925744>',
  welcome: '<:welcome:1539037082356424775>',
  arrow: '<:setinha:1549112833642336286>',
  link: '<:link:1571738667444215858>',
  likeAlt: '<:like_StorM:1530945533214982214>',
  dislikeAlt: '<:deslike_StorM:1530945578903670804>',
  ranking: '<:ranking:1571125807747964988>',
  balance: '<:saldo:1571666881289658438>',
  hammer: '<:martelo_StorM:1530945837046435850>',
  ai: '<:ia:1571125124294250596>',
  idea: '<:lampada_StorM:1530945689922834545>',
};

const TAG_REGEX = /^<(a?):([a-zA-Z0-9_]+):(\d+)>$/;
const GLOBAL_TAG_REGEX = /<(a?):([a-zA-Z0-9_]+):(\d+)>/g;

const dynamicEmojis = {};
const liveAccessibleByName = {};
const liveAccessibleIds = new Set();
const baseByEmojiName = {};

for (const val of Object.values(BASE_EMOJIS)) {
  if (typeof val !== 'string') continue;
  const m = val.trim().match(TAG_REGEX);
  if (m) {
    baseByEmojiName[m[2].toLowerCase()] = val.trim();
  }
}

let dbLoaded = false;
let lastSyncMs = 0;

function getDbApi() {
  try {
    return require('../database/db');
  } catch {
    return null;
  }
}

function ensureLoadedFromDb() {
  if (dbLoaded) return;
  const dbApi = getDbApi();
  if (!dbApi || typeof dbApi.getSettingJson !== 'function') return;
  try {
    const saved = dbApi.getSettingJson('auto_emojis_map', {});
    if (saved && typeof saved === 'object') {
      for (const [key, tag] of Object.entries(saved)) {
        if (typeof tag === 'string' && TAG_REGEX.test(tag.trim())) {
          dynamicEmojis[key.toLowerCase()] = tag.trim();
        }
      }
    }
    dbLoaded = true;
  } catch {
    // banco ainda inicializando
  }
}

function persistDynamicMap() {
  const dbApi = getDbApi();
  if (!dbApi || typeof dbApi.setSetting !== 'function') return;
  try {
    dbApi.setSetting('auto_emojis_map', dynamicEmojis);
  } catch {
    // silencioso
  }
}

function formatEmojiTag(emojiObj) {
  if (!emojiObj?.id || !emojiObj?.name) return null;
  return `<${emojiObj.animated ? 'a' : ''}:${emojiObj.name}:${emojiObj.id}>`;
}

function learnFromText(text) {
  if (!text || typeof text !== 'string') return false;
  ensureLoadedFromDb();
  let changed = false;
  GLOBAL_TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = GLOBAL_TAG_REGEX.exec(text)) !== null) {
    const fullTag = match[0];
    const nameKey = match[2].toLowerCase();
    if (dynamicEmojis[nameKey] !== fullTag) {
      dynamicEmojis[nameKey] = fullTag;
      changed = true;
    }
  }
  if (changed) persistDynamicMap();
  return changed;
}

async function syncFromClient(client, { force = false } = {}) {
  if (!client) return 0;
  const now = Date.now();
  if (!force && now - lastSyncMs < 5 * 60 * 1000) return Object.keys(liveAccessibleByName).length;
  lastSyncMs = now;
  ensureLoadedFromDb();

  let changed = false;

  if (client.emojis?.cache) {
    for (const emojiObj of client.emojis.cache.values()) {
      const tag = formatEmojiTag(emojiObj);
      if (!tag) continue;
      const nameKey = emojiObj.name.toLowerCase();
      liveAccessibleByName[nameKey] = tag;
      liveAccessibleIds.add(String(emojiObj.id));
      if (dynamicEmojis[nameKey] !== tag) {
        dynamicEmojis[nameKey] = tag;
        changed = true;
      }
    }
  }

  if (client.application?.emojis && typeof client.application.emojis.fetch === 'function') {
    const appEmojis = await client.application.emojis.fetch().catch(() => null);
    if (appEmojis) {
      for (const emojiObj of appEmojis.values()) {
        const tag = formatEmojiTag(emojiObj);
        if (!tag) continue;
        const nameKey = emojiObj.name.toLowerCase();
        liveAccessibleByName[nameKey] = tag;
        liveAccessibleIds.add(String(emojiObj.id));
        if (dynamicEmojis[nameKey] !== tag) {
          dynamicEmojis[nameKey] = tag;
          changed = true;
        }
      }
    }
  }

  if (changed) persistDynamicMap();
  return Object.keys(liveAccessibleByName).length;
}

function get(keyOrName) {
  if (!keyOrName || typeof keyOrName !== 'string') return undefined;
  ensureLoadedFromDb();

  const raw = keyOrName.trim();
  const cleanKey = raw.replace(/^:+|:+$/g, '');
  const lower = cleanKey.toLowerCase();

  // 1. Respeita primeiro as chaves configuradas em BASE_EMOJIS (auto-curando apenas pelo nome real do emoji dentro da tag)
  const baseVal = BASE_EMOJIS[cleanKey];
  if (typeof baseVal === 'string') {
    const m = baseVal.trim().match(TAG_REGEX);
    if (m) {
      const emojiNameLower = m[2].toLowerCase();
      const emojiId = m[3];
      if (liveAccessibleIds.size > 0 && !liveAccessibleIds.has(emojiId) && liveAccessibleByName[emojiNameLower]) {
        return liveAccessibleByName[emojiNameLower];
      }
    }
    return baseVal;
  }

  // 2. Busca por nome direto de emoji acessível ao vivo, salvo no banco ou nos padrões
  if (liveAccessibleByName[lower]) return liveAccessibleByName[lower];
  if (dynamicEmojis[lower]) return dynamicEmojis[lower];
  if (baseByEmojiName[lower]) return baseByEmojiName[lower];

  return undefined;
}

function resolveText(text) {
  if (!text || typeof text !== 'string') return text;
  ensureLoadedFromDb();
  learnFromText(text);

  return text.replace(/(<a?:([a-zA-Z0-9_]+):(\d+)>)|:([a-zA-Z][a-zA-Z0-9_]{1,31}):/g, (full, fullTag, tagName, tagId, shortName) => {
    if (fullTag) {
      const nameLower = tagName.toLowerCase();
      if (liveAccessibleIds.size > 0 && !liveAccessibleIds.has(tagId) && liveAccessibleByName[nameLower]) {
        return liveAccessibleByName[nameLower];
      }
      return fullTag;
    }

    const resolved = get(shortName);
    return resolved || full;
  });
}

function toComponent(input) {
  if (!input) return undefined;
  const rawStr = String(input).trim();
  const resolved = get(rawStr) || rawStr;
  const match = resolved.trim().match(TAG_REGEX);
  if (match) {
    return {
      id: match[3],
      name: match[2],
      animated: match[1] === 'a',
    };
  }
  if (resolved.length <= 14 && /[^\x00-\x7F]/.test(resolved)) {
    return { name: resolved };
  }
  return undefined;
}

const target = {
  ...BASE_EMOJIS,
  get,
  learnFromText,
  resolveText,
  syncFromClient,
  toComponent,
};

const emojis = new Proxy(target, {
  get(obj, prop, receiver) {
    if (typeof prop === 'symbol') return Reflect.get(obj, prop, receiver);
    if (prop in obj) {
      if (typeof obj[prop] === 'string') {
        return get(prop) || obj[prop];
      }
      return obj[prop];
    }
    return get(prop);
  },
});

module.exports = emojis;