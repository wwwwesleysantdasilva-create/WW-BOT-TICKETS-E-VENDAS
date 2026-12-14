# Discord Sales Bot V2 (Multi-Gateway Pix + Estoque Misto + Tickets HTML + Antifraude + Defesa MED)

Bot completo em Node.js 20+, `discord.js` v14 (100% Components V2 / Containers V2), `better-sqlite3` (WAL) e Express para Webhooks, pronto para deploy no Railway com Volume persistente montado em `/data`.

## Passo a Passo para Subir no Railway

1. Suba esta pasta para um repositorio privado no GitHub.
2. No Railway, crie um novo projeto conectado ao repositorio.
3. Adicione um **Volume** no servico montado exatamente em `/data`.
4. Em **Settings -> Networking**, clique em **Generate Domain** para gerar sua URL publica.
5. Configure as variaveis de ambiente em **Variables**:
   - `DISCORD_TOKEN`
   - `DISCORD_CLIENT_ID`
   - `DISCORD_GUILD_ID`
   - `PUBLIC_BASE_URL` (ex: `https://seu-bot.up.railway.app`)
   - `WEBHOOK_SECRET` (string aleatoria forte)
   - `ENCRYPTION_KEY` (string aleatoria longa)
   - `DATA_DIR=/data`
   - `TZ=America/Sao_Paulo`
6. No Discord Developer Portal, ative as 3 Privileged Gateway Intents:
   - **Presence Intent**
   - **Server Members Intent**
   - **Message Content Intent**
7. Os comandos Slash sao registrados automaticamente na inicializacao (ou manualmente com `npm run deploy`).

## Comandos Principais

- `/painel` — Painel completo de configuracao (Gateways, Produtos/Variacoes/Estoque, Cupons, Canais/Cargos, Regras/Toggle E-mail, Tickets e Estatisticas/Backup).
- `/dossie` — Cruzamento completo de dados por usuario, ID, CPF/CNPJ, e-mail, pedido, TxID ou EndToEndId.
- `/buscar_pix` — Busca rapida de transacoes Pix.
- `/blacklist` — Gerencia bloqueios por Discord ID, CPF/CNPJ ou e-mail.
- `/med` — Gera Dossie de Defesa de MED em HTML (pronto para imprimir em PDF) e TXT com provas cruzadas.

## URLs de Webhook

Configure no painel do seu gateway (o `secret` protege a rota):
- PushinPay: `POST {PUBLIC_BASE_URL}/webhooks/pushinpay?secret={WEBHOOK_SECRET}`
- Mercado Pago: `POST {PUBLIC_BASE_URL}/webhooks/mercadopago?secret={WEBHOOK_SECRET}`
- Efi Bank: `POST {PUBLIC_BASE_URL}/webhooks/efi?secret={WEBHOOK_SECRET}`
- Asaas: `POST {PUBLIC_BASE_URL}/webhooks/asaas?secret={WEBHOOK_SECRET}`

## Personalizacao Visual

Toda a paleta de cores e textos base ficam centralizados em `src/ui/theme.js` e `src/ui/containerHelper.js`.
