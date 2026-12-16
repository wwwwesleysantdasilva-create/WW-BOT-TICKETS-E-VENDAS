const emojis = {
  // Vitrine, pedidos, carrinho e estoque
  order: '<:pedidoouadicionar:1582186074254352444>',
  delivered: '<:pedidoentregue:1582187978262843422>',
  price: '<:creditcard:1577014459505975296>',
  cart: '<:carrinho:1571124624417095740>',
  stock: '<:package1:1571125254733041725>',
  preview: '<:globe:1571125026738937916>',
  bullet: '<:emoji_115:1577166290739667077>',
  plus: '<:mais:1582405252563603526>',
  minus: '<:menos:1582405310323236905>',
  verified: '<:v_:1543470056304807938>',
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

  // Gerais / status / auditoria / navegação
  check: '<:Correto:1571738159694225459>',
  checkAlt: '<:1263789855834505261:1539040297772912782>',
  error: '<:negative:1539069715413078106>',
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

function toComponent(input) {
  const raw = typeof emojis[input] === 'string' ? emojis[input] : String(input || '');
  const match = raw.trim().match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (!match) return undefined;
  return match[1] === 'a'
    ? { id: match[3], animated: true }
    : { id: match[3] };
}

module.exports = {
  ...emojis,
  toComponent,
};