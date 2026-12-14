const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const { validateEnv, env } = require('./config/env');

async function deploySlashCommands() {
  validateEnv();

  const commandsDir = path.join(__dirname, 'commands');
  const files = fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'));
  const body = [];

  for (const file of files) {
    const cmd = require(path.join(commandsDir, file));
    if (cmd?.data && typeof cmd.data.toJSON === 'function') {
      body.push(cmd.data.toJSON());
    }
  }

  const rest = new REST({ version: '10' }).setToken(env.discordToken);

  if (env.discordGuildId) {
    await rest.put(Routes.applicationGuildCommands(env.discordClientId, env.discordGuildId), { body });
    console.log(`[DEPLOY] ${body.length} comando(s) registrado(s) na guild ${env.discordGuildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(env.discordClientId), { body });
    console.log(`[DEPLOY] ${body.length} comando(s) registrado(s) globalmente.`);
  }
}

if (require.main === module) {
  deploySlashCommands()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[DEPLOY] Falha ao registrar comandos:', err);
      process.exit(1);
    });
}

module.exports = { deploySlashCommands };
