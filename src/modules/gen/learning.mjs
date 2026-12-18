import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionsBitField
} from "discord.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_ACTIVE_LESSONS_IN_PROMPT = 40;
const MAX_PROMPT_CHARS = 4500;
const PASSIVE_LEARN_DELAY_MS = 10 * 60 * 1000; // 10 min após última msg da equipe
const DAILY_REVIEW_HOUR_BRT = 21; // 21:00 horário de Brasília

const safeParseJson = (raw = "") => {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
};

const getBrazilDateParts = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value || "00";
  let hour = parseInt(get("hour"), 10);
  if (hour === 24) hour = 0;
  return {
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
    hour
  };
};

export const createLearningManager = ({
  client,
  askGemini,
  getKnowledge = () => "",
  getSalesKb = () => "",
  staffRoleId,
  dataDir = "./data",
  learningChannelId = "",
  bridge = null
}) => {
  let activeDir = dataDir;
  try {
    mkdirSync(activeDir, { recursive: true });
  } catch (e) {
    console.warn(`⚠️ Não consegui criar ${activeDir} (${e.message}). Usando ./data.`);
    activeDir = "./data";
    mkdirSync(activeDir, { recursive: true });
  }

  const filePath = join(activeDir, "aprendizado.json");
  const sessionsPath = join(activeDir, "daily_sessions.json");

  const loadStore = () => {
    if (!existsSync(filePath)) return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: "" };
    try {
      const data = JSON.parse(readFileSync(filePath, "utf8"));
      if (!Array.isArray(data.lessons)) return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: "" };
      return {
        version: 1,
        seq: Number(data.seq) || data.lessons.length,
        lessons: data.lessons,
        lastDailyReviewDate: String(data.lastDailyReviewDate || "")
      };
    } catch (e) {
      console.error("❌ Erro ao ler aprendizado.json:", e.message);
      return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: "" };
    }
  };

  const loadSessions = () => {
    if (!existsSync(sessionsPath)) return [];
    try {
      const data = JSON.parse(readFileSync(sessionsPath, "utf8"));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  };

  let store = loadStore();
  let sessions = loadSessions();

  const reloadStore = () => {
    store = loadStore();
  };

  const saveStore = () => {
    try {
      const tmp = `${filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
      renameSync(tmp, filePath);
    } catch (e) {
      console.error("❌ Erro ao salvar aprendizado.json:", e.message);
    }
  };

  const saveSessions = () => {
    try {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      sessions = sessions.filter((s) => new Date(s.savedAt || 0).getTime() >= cutoff).slice(-80);
      const tmp = `${sessionsPath}.tmp`;
      writeFileSync(tmp, JSON.stringify(sessions, null, 2), "utf8");
      renameSync(tmp, sessionsPath);
    } catch (e) {
      console.error("❌ Erro ao salvar daily_sessions.json:", e.message);
    }
  };

  const nextId = () => {
    reloadStore();
    store.seq += 1;
    return `L-${String(store.seq).padStart(4, "0")}`;
  };

  const isStaffMember = (member) =>
    Boolean(bridge?.isTeamMember?.(member)) ||
    (!!staffRoleId && !!member?.roles?.cache?.has(staffRoleId)) ||
    !!member?.permissions?.has(PermissionsBitField.Flags.ManageMessages);

  const passiveTimers = new Map();
  const analyzedLastMsg = new Map();
  const staffTrack = new Map();
  let dailyTimer = null;
  let dailyReviewRunning = false;

  const markStaffParticipant = (threadId, userId) => {
    if (!staffTrack.has(threadId)) staffTrack.set(threadId, new Set());
    staffTrack.get(threadId).add(userId);
  };

  const resolveLearningChannelId = () =>
    String(bridge?.getLearningChannelId?.() || learningChannelId || "").trim();

  const getLearningChannel = async () => {
    if (bridge?.getLearningChannel) {
      const ch = await bridge.getLearningChannel(client).catch(() => null);
      if (ch?.isTextBased?.()) return ch;
    }
    const chId = resolveLearningChannelId();
    if (!chId) return null;
    try {
      return await client.channels.fetch(chId);
    } catch (e) {
      console.warn("⚠️ Não consegui acessar canal de aprendizado:", e.message);
      return null;
    }
  };

  const getModLogChannel = async () => {
    if (bridge?.getModLogChannel) {
      const ch = await bridge.getModLogChannel(client).catch(() => null);
      if (ch?.isTextBased?.()) return ch;
    }
    return getLearningChannel();
  };

  const getApprovedPromptBlock = (mode = "ticket") => {
    const allowedScopes = mode === "sales" ? ["vendas", "ambos"] : ["suporte", "ambos"];
    const approved = store.lessons
      .filter((l) => l.status === "approved" && allowedScopes.includes(l.scope))
      .slice(-MAX_ACTIVE_LESSONS_IN_PROMPT);

    if (!approved.length) return "";

    const lines = [];
    let total = 0;
    for (const l of approved) {
      const line = `- [${l.id} | ${l.category}] ${l.title}: ${l.rule}`;
      if (total + line.length > MAX_PROMPT_CHARS) break;
      lines.push(line);
      total += line.length;
    }

    if (!lines.length) return "";

    return (
      `[MEMÓRIA APRENDIDA E APROVADA PELA EQUIPE]\n` +
      `Use as lições abaixo como complemento real de atendimento e estilo da equipe. ` +
      `Elas nunca sobrescrevem políticas fixas (sem reembolso, segredo do pack, fichas do catálogo e preços).\n` +
      lines.join("\n")
    );
  };

  const logModeration = async (title, details) => {
    const ch = await getModLogChannel();
    if (!ch?.isTextBased?.()) return;
    await ch
      .send({
        content: `**[${title}]**\n${details}`.slice(0, 1900),
        allowedMentions: { parse: [] }
      })
      .catch(() => {});
  };

  const postApprovalCard = async (lesson) => {
    const ch = await getLearningChannel();
    if (!ch?.isTextBased?.()) {
      console.warn("⚠️ Canal de aprendizado não disponível: lição salva como pendente.");
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle(`Nova lição sugerida (${lesson.id})`)
      .setColor(0xf59e0b)
      .addFields(
        { name: "Título", value: lesson.title.slice(0, 256) },
        { name: "Regra / Aprendizado", value: lesson.rule.slice(0, 1024) },
        { name: "Escopo", value: `\`${lesson.scope}\``, inline: true },
        { name: "Categoria", value: `\`${lesson.category}\``, inline: true },
        { name: "Origem", value: `${lesson.sourceLabel} (${lesson.threadName || "tópico"})`, inline: true }
      )
      .setFooter({ text: lesson.reason ? `Motivo: ${lesson.reason.slice(0, 180)}` : "Aguardando revisão da equipe" });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`learn_approve:${lesson.id}`)
        .setLabel("Aprovar")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`learn_reject:${lesson.id}`)
        .setLabel("Rejeitar")
        .setStyle(ButtonStyle.Danger)
    );

    await ch.send({ embeds: [embed], components: [row] }).catch((e) => {
      console.error("❌ Erro ao enviar card de aprovação:", e.message);
    });
  };

  const EXTRACTOR_PROMPT = `Você é o analista de aprendizado contínuo da Gen (IA da WW SENSI).
Leia a transcrição de um atendimento real (suporte ou vendas) e decida se existe alguma LIÇÃO NOVA E REUTILIZÁVEL para melhorar futuros atendimentos.

REGRAS RÍGIDAS DE SEGURANÇA:
1. SÓ extraia algo se for realmente NOVO (não coberto pela base oficial nem pelas lições já aprovadas) e ÚTIL para atendimentos futuros: por exemplo, uma nova solução técnica de iOS que a equipe aplicou, uma objeção de venda bem contornada, uma forma mais humana e eficaz que a equipe conduziu um cliente difícil ou uma dúvida recorrente.
2. Se o atendimento foi rotineiro, já coberto pela base, inconclusivo ou específico de um único pedido, responda exatamente: {"lessons": []}
3. NUNCA inclua dados pessoais ou sensíveis: nomes de clientes, chaves Pix, valores pagos individuais, IDs de pedido, links de Telegram ou comprovantes.
4. NUNCA crie lições que violem o segredo interno dos packs, que prometam reembolso/reenvio de link ou que inventem preços/recursos fora do catálogo.
5. Extraia no máximo 2 lições curtas, diretas e acionáveis, em português do Brasil, sem emojis.

Responda APENAS com JSON válido neste formato:
{
  "lessons": [
    {
      "scope": "suporte" | "vendas" | "ambos",
      "category": "uma ou duas palavras (ex: iOS, vendas, objeção, atalhos, postura)",
      "title": "título curto (até 60 caracteres)",
      "rule": "instrução clara e reutilizável (até 300 caracteres)",
      "reason": "por que isso ajuda em atendimentos futuros (até 140 caracteres)"
    }
  ]
}`;

  const DAILY_REVIEW_PROMPT = `Você faz a revisão diária dos próprios atendimentos da Gen (IA da WW SENSI).
Abaixo estão resumos/transcrições de vários atendimentos realizados hoje.
Identifique padrões recorrentes, falhas que a Gen pode evitar amanhã, dúvidas novas dos clientes ou jeitos melhores de explicar soluções.

REGRAS RÍGIDAS:
1. SÓ crie lições realmente NOVAS e úteis para melhorar atendimentos futuros (não repita a base nem lições já existentes/rejeitadas).
2. Se hoje não houve nenhum aprendizado novo relevante, responda exatamente: {"summary": "Resumo curto do dia em 1 frase.", "lessons": []}
3. NUNCA inclua dados pessoais, IDs de pedido, nomes de clientes, chaves Pix ou links de Telegram.
4. NUNCA viole políticas fixas (sem reembolso, segredo dos packs, fichas oficiais).
5. Extraia no máximo 3 lições curtas, diretas e acionáveis, em português do Brasil, sem emojis.

Responda APENAS com JSON válido:
{
  "summary": "resumo do dia em 1 ou 2 frases",
  "lessons": [
    {
      "scope": "suporte" | "vendas" | "ambos",
      "category": "1 ou 2 palavras",
      "title": "título curto (até 60 chars)",
      "rule": "regra prática reutilizável (até 300 chars)",
      "reason": "motivo (até 140 chars)"
    }
  ]
}`;

  const captureThreadTranscript = async (thread) => {
    const fetched = await thread.messages.fetch({ limit: 40 });
    const ordered = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const trackedStaff = staffTrack.get(thread.id) || new Set();
    let hasHumanStaff = false;
    let hasGenReply = false;
    const lines = [];

    for (const m of ordered) {
      const content = (m.content || "").trim();
      if (!content) continue;
      if (/^!aprender\b/i.test(content)) continue;
      if (/^\[ATENDIMENTO (ENCERRADO|CONCLUÍDO)/i.test(content)) continue;

      let speaker = "CLIENTE";
      if (m.author.id === client.user.id) {
        speaker = "GEN (IA)";
        hasGenReply = true;
      } else if (m.author.bot) {
        speaker = "OUTRO_BOT";
      } else {
        const member = m.member || thread.guild?.members?.cache?.get(m.author.id);
        if (trackedStaff.has(m.author.id) || isStaffMember(member)) {
          speaker = "EQUIPE (HUMANO)";
          hasHumanStaff = true;
        }
      }
      lines.push(`${speaker}: ${content.slice(0, 500)}`);
    }

    return {
      ordered,
      lines,
      hasHumanStaff,
      hasGenReply,
      lastMsgId: ordered.length ? ordered[ordered.length - 1].id : null
    };
  };

  const recordThreadForDailyReview = async (thread, mode = "ticket", origin = "ia") => {
    try {
      if (!thread?.id) return false;
      const cap = await captureThreadTranscript(thread);
      if (cap.lines.length < 3 || (!cap.hasGenReply && !cap.hasHumanStaff)) return false;

      const idx = sessions.findIndex((s) => s.threadId === thread.id);
      const entry = {
        threadId: thread.id,
        threadName: (thread.name || "tópico").slice(0, 80),
        mode,
        origin: cap.hasHumanStaff ? "equipe" : origin,
        transcript: cap.lines.join("\n").slice(0, 2600),
        savedAt: new Date().toISOString(),
        reviewed: false
      };

      if (idx >= 0) sessions[idx] = entry;
      else sessions.push(entry);
      saveSessions();
      return true;
    } catch {
      return false;
    }
  };

  const analyzeThreadNow = async (thread, mode = "ticket", origin = "equipe", force = false) => {
    const ch = await getLearningChannel();
    if (!ch?.isTextBased?.()) return { extracted: 0, reason: "Canal de aprendizado não disponível." };

    try {
      const cap = await captureThreadTranscript(thread);
      if (cap.ordered.length < 3) return { extracted: 0, reason: "Conversa muito curta." };

      if (!force && cap.lastMsgId && analyzedLastMsg.get(thread.id) === cap.lastMsgId) {
        return { extracted: 0, reason: "Já analisado até esta mensagem." };
      }
      if (cap.lastMsgId) analyzedLastMsg.set(thread.id, cap.lastMsgId);

      if (cap.lines.length < 3) return { extracted: 0, reason: "Poucas mensagens úteis." };

      if (cap.hasGenReply || cap.hasHumanStaff) {
        const idx = sessions.findIndex((s) => s.threadId === thread.id);
        const entry = {
          threadId: thread.id,
          threadName: (thread.name || "tópico").slice(0, 80),
          mode,
          origin: cap.hasHumanStaff ? "equipe" : origin,
          transcript: cap.lines.join("\n").slice(0, 2600),
          savedAt: new Date().toISOString(),
          reviewed: false
        };
        if (idx >= 0) sessions[idx] = entry;
        else sessions.push(entry);
        saveSessions();
      }

      reloadStore();
      const transcript = cap.lines.join("\n").slice(0, 6000);
      const existingSummary = store.lessons
        .filter((l) => l.status !== "rejected")
        .slice(-50)
        .map((l) => `- [${l.status}] ${l.title}: ${l.rule}`)
        .join("\n");

      const rejectedSummary = store.lessons
        .filter((l) => l.status === "rejected")
        .slice(-20)
        .map((l) => `- ${l.title}`)
        .join("\n");

      const currentKb = mode === "sales" ? getSalesKb() : getKnowledge();

      const contextText =
        `TIPO DE TÓPICO: ${mode === "sales" ? "Carrinho de Vendas" : "Ticket de Suporte"}\n` +
        `ORIGEM: ${cap.hasHumanStaff ? "Teve intervenção da equipe humana" : "Conduzido pela IA"}\n\n` +
        `LIÇÕES JÁ EXISTENTES (não repetir):\n${existingSummary || "(nenhuma)"}\n\n` +
        `LIÇÕES REJEITADAS ANTERIORMENTE (não sugerir de novo):\n${rejectedSummary || "(nenhuma)"}\n\n` +
        `RESUMO DA BASE ATUAL (não repetir o que já está aqui):\n` +
        `${String(currentKb || "").slice(0, 4500)}\n\n` +
        `TRANSCRIÇÃO DO ATENDIMENTO:\n${transcript}`;

      const raw = await askGemini([{ role: "user", text: contextText }], {
        system: EXTRACTOR_PROMPT,
        clock: false,
        temperature: 0.15
      });

      const parsed = safeParseJson(raw);
      const list = Array.isArray(parsed?.lessons) ? parsed.lessons.slice(0, 2) : [];
      if (!list.length) return { extracted: 0, reason: "Nenhuma lição nova encontrada." };

      let created = 0;
      for (const item of list) {
        const title = String(item.title || "").trim().slice(0, 80);
        const rule = String(item.rule || "").trim().slice(0, 400);
        if (!title || !rule) continue;

        const scope = ["suporte", "vendas", "ambos"].includes(item.scope)
          ? item.scope
          : mode === "sales"
          ? "vendas"
          : "suporte";

        const lesson = {
          id: nextId(),
          status: "pending",
          scope,
          category: String(item.category || "geral").trim().slice(0, 30),
          title,
          rule,
          reason: String(item.reason || "").trim().slice(0, 180),
          source: cap.hasHumanStaff ? "equipe" : origin,
          sourceLabel: cap.hasHumanStaff ? "Atendimento da Equipe" : "Atendimento da IA",
          threadId: thread.id,
          threadName: (thread.name || "").slice(0, 80),
          createdAt: new Date().toISOString()
        };

        store.lessons.push(lesson);
        saveStore();
        await postApprovalCard(lesson);
        created += 1;
      }

      return { extracted: created, reason: created ? "Enviado para aprovação." : "Nada válido." };
    } catch (e) {
      console.error("❌ Erro ao extrair aprendizado:", e.message);
      return { extracted: 0, reason: e.message };
    }
  };

  const runDailySelfReview = async ({ force = false } = {}) => {
    if (dailyReviewRunning) return { reviewed: 0, created: 0, skipped: true };
    dailyReviewRunning = true;

    try {
      reloadStore();
      const { dateKey } = getBrazilDateParts();
      const ch = await getLearningChannel();
      if (!ch?.isTextBased?.()) return { reviewed: 0, created: 0, skipped: true };

      const pendingSessions = sessions.filter((s) => !s.reviewed).slice(-12);
      if (!pendingSessions.length) {
        if (force) {
          await ch
            .send({
              content: "**[REVISÃO DIÁRIA DA GEN]** Nenhum atendimento novo pendente de revisão nas últimas 24h.",
              allowedMentions: { parse: [] }
            })
            .catch(() => {});
        }
        store.lastDailyReviewDate = dateKey;
        saveStore();
        return { reviewed: 0, created: 0 };
      }

      const existingSummary = store.lessons
        .filter((l) => l.status !== "rejected")
        .slice(-50)
        .map((l) => `- [${l.status}] ${l.title}: ${l.rule}`)
        .join("\n");

      const rejectedSummary = store.lessons
        .filter((l) => l.status === "rejected")
        .slice(-20)
        .map((l) => `- ${l.title}`)
        .join("\n");

      const batchText = pendingSessions
        .map(
          (s, i) =>
            `--- ATENDIMENTO ${i + 1} (${s.mode === "sales" ? "Vendas" : "Suporte"} | ${s.origin} | ${s.threadName}) ---\n${s.transcript}`
        )
        .join("\n\n")
        .slice(0, 12000);

      const promptInput =
        `LIÇÕES JÁ EXISTENTES:\n${existingSummary || "(nenhuma)"}\n\n` +
        `LIÇÕES REJEITADAS:\n${rejectedSummary || "(nenhuma)"}\n\n` +
        `ATENDIMENTOS PARA REVISÃO DIÁRIA (${pendingSessions.length}):\n${batchText}`;

      const raw = await askGemini([{ role: "user", text: promptInput }], {
        system: DAILY_REVIEW_PROMPT,
        clock: false,
        temperature: 0.2
      });

      const parsed = safeParseJson(raw);
      const list = Array.isArray(parsed?.lessons) ? parsed.lessons.slice(0, 3) : [];
      const summary = String(parsed?.summary || "Revisão diária concluída.").trim().slice(0, 350);

      let created = 0;
      for (const item of list) {
        const title = String(item.title || "").trim().slice(0, 80);
        const rule = String(item.rule || "").trim().slice(0, 400);
        if (!title || !rule) continue;

        const scope = ["suporte", "vendas", "ambos"].includes(item.scope) ? item.scope : "ambos";
        const lesson = {
          id: nextId(),
          status: "pending",
          scope,
          category: String(item.category || "revisao-diaria").trim().slice(0, 30),
          title,
          rule,
          reason: String(item.reason || "Extraído na revisão diária automática da Gen").trim().slice(0, 180),
          source: "daily_self_review",
          sourceLabel: "Revisão Diária da Gen",
          threadId: "daily",
          threadName: `${pendingSessions.length} atendimento(s)`,
          createdAt: new Date().toISOString()
        };

        store.lessons.push(lesson);
        saveStore();
        await postApprovalCard(lesson);
        created += 1;
      }

      const reviewedIds = new Set(pendingSessions.map((s) => s.threadId));
      for (const s of sessions) {
        if (reviewedIds.has(s.threadId)) s.reviewed = true;
      }
      saveSessions();

      store.lastDailyReviewDate = dateKey;
      saveStore();

      await ch
        .send({
          content:
            `**[REVISÃO DIÁRIA DA GEN — ${dateKey}]**\n` +
            `- **Atendimentos revisados:** \`${pendingSessions.length}\`\n` +
            `- **Novas lições sugeridas:** \`${created}\`\n` +
            `- **Resumo:** ${summary}`,
          allowedMentions: { parse: [] }
        })
        .catch(() => {});

      return { reviewed: pendingSessions.length, created };
    } catch (e) {
      console.error("❌ Erro na revisão diária da Gen:", e.message);
      return { reviewed: 0, created: 0, error: e.message };
    } finally {
      dailyReviewRunning = false;
    }
  };

  const startDailyScheduler = () => {
    if (dailyTimer) return;
    dailyTimer = setInterval(() => {
      const cfg = bridge?.getGenSettings?.();
      if (cfg && (!cfg.enabled || !cfg.dailyReviewEnabled)) return;
      const { dateKey, hour } = getBrazilDateParts();
      if (hour >= DAILY_REVIEW_HOUR_BRT && store.lastDailyReviewDate !== dateKey) {
        runDailySelfReview({ force: false }).catch(() => {});
      }
    }, 15 * 60 * 1000);
    if (typeof dailyTimer.unref === "function") dailyTimer.unref();
  };

  const stopDailyScheduler = () => {
    if (dailyTimer) {
      clearInterval(dailyTimer);
      dailyTimer = null;
    }
  };

  const schedulePassiveLearning = (thread, mode = "ticket", origin = "equipe", delayMs = PASSIVE_LEARN_DELAY_MS) => {
    if (!thread?.id) return;
    const old = passiveTimers.get(thread.id);
    if (old) clearTimeout(old);

    const timer = setTimeout(() => {
      passiveTimers.delete(thread.id);
      analyzeThreadNow(thread, mode, origin, false).catch(() => {});
    }, delayMs);

    passiveTimers.set(thread.id, timer);
  };

  const handleButtonInteraction = async (interaction) => {
    if (!interaction.isButton()) return false;
    const id = interaction.customId || "";
    if (!id.startsWith("learn_approve:") && !id.startsWith("learn_reject:")) return false;

    if (!isStaffMember(interaction.member)) {
      await interaction.reply({ content: "Apenas a equipe pode revisar lições.", ephemeral: true }).catch(() => {});
      return true;
    }

    reloadStore();
    const [action, lessonId] = id.split(":");
    const lesson = store.lessons.find((l) => l.id === lessonId);
    if (!lesson) {
      await interaction.reply({ content: `Lição \`${lessonId}\` não encontrada.`, ephemeral: true }).catch(() => {});
      return true;
    }

    const approved = action === "learn_approve";
    lesson.status = approved ? "approved" : "rejected";
    lesson.reviewedBy = interaction.user.tag;
    lesson.reviewedAt = new Date().toISOString();
    saveStore();

    const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0] || new EmbedBuilder())
      .setColor(approved ? 0x22c55e : 0xef4444)
      .setFooter({
        text: `${approved ? "APROVADA" : "REJEITADA"} por ${interaction.user.username} — ${
          approved ? "ativa imediatamente na Gen" : "descartada"
        }`
      });

    const disabledRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`done_approve:${lesson.id}`)
        .setLabel(approved ? "Aprovada" : "Aprovar")
        .setStyle(ButtonStyle.Success)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`done_reject:${lesson.id}`)
        .setLabel(!approved ? "Rejeitada" : "Rejeitar")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(true)
    );

    await interaction.update({ embeds: [updatedEmbed], components: [disabledRow] }).catch(() => {});
    return true;
  };

  const handleLearningCommand = async (msg, mode = null) => {
    const content = (msg.content || "").trim();
    if (!content.startsWith("!")) return false;
    if (!isStaffMember(msg.member)) return false;

    if (/^!aprender$/i.test(content) && (mode === "ticket" || mode === "sales")) {
      await msg.delete().catch(() => {});
      const res = await analyzeThreadNow(msg.channel, mode, "equipe", true);
      if (res.extracted === 0) {
        const ch = await getLearningChannel();
        if (ch?.isTextBased?.()) {
          await ch
            .send({
              content: `**[ANÁLISE MANUAL (!aprender)]**\nTópico: **${msg.channel.name}** — ${res.reason}`,
              allowedMentions: { parse: [] }
            })
            .catch(() => {});
        }
      }
      return true;
    }

    const activeLearningId = resolveLearningChannelId();
    if (!activeLearningId || msg.channelId !== activeLearningId) return false;

    if (/^!revisar$/i.test(content)) {
      await msg.reply({ content: "Iniciando revisão diária dos atendimentos recentes...", allowedMentions: { parse: [] } });
      await runDailySelfReview({ force: true });
      return true;
    }

    if (/^!licoes$/i.test(content)) {
      reloadStore();
      const approved = store.lessons.filter((l) => l.status === "approved");
      if (!approved.length) {
        await msg.reply({ content: "Nenhuma lição aprovada ainda.", allowedMentions: { parse: [] } });
        return true;
      }
      const list = approved
        .map((l) => `\`${l.id}\` **[${l.scope} | ${l.category}]** ${l.title} — ${l.rule}`)
        .join("\n")
        .slice(0, 1900);
      await msg.reply({ content: `**Lições ativas (${approved.length}):**\n${list}`, allowedMentions: { parse: [] } });
      return true;
    }

    const remMatch = content.match(/^!remover\s+(L-\d+)$/i);
    if (remMatch) {
      reloadStore();
      const targetId = remMatch[1].toUpperCase();
      const idx = store.lessons.findIndex((l) => l.id === targetId);
      if (idx === -1) {
        await msg.reply({ content: `Lição \`${targetId}\` não encontrada.`, allowedMentions: { parse: [] } });
        return true;
      }
      const [removed] = store.lessons.splice(idx, 1);
      saveStore();
      await msg.reply({
        content: `Lição \`${removed.id}\` (**${removed.title}**) removida da memória.`,
        allowedMentions: { parse: [] }
      });
      return true;
    }

    const teachMatch = content.match(/^!ensinar\s+(?:(suporte|vendas|ambos)\s+)?([\s\S]+)$/i);
    if (teachMatch) {
      const scope = (teachMatch[1] || "ambos").toLowerCase();
      const rule = teachMatch[2].trim().slice(0, 400);
      if (!rule) return true;

      const lesson = {
        id: nextId(),
        status: "approved",
        scope,
        category: "manual",
        title: rule.split(/[.!?\n]/)[0].slice(0, 60),
        rule,
        reason: "Adicionada manualmente pela equipe",
        source: "manual",
        sourceLabel: "Manual",
        createdAt: new Date().toISOString(),
        reviewedBy: msg.author.tag,
        reviewedAt: new Date().toISOString()
      };
      store.lessons.push(lesson);
      saveStore();

      await msg.reply({
        content: `Lição \`${lesson.id}\` salva e ativada para **${scope}**: ${lesson.rule}`,
        allowedMentions: { parse: [] }
      });
      return true;
    }

    return false;
  };

  return {
    reloadStore,
    getApprovedPromptBlock,
    schedulePassiveLearning,
    analyzeThreadNow,
    recordThreadForDailyReview,
    runDailySelfReview,
    startDailyScheduler,
    stopDailyScheduler,
    handleButtonInteraction,
    handleLearningCommand,
    markStaffParticipant,
    logModeration
  };
};