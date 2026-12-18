const fs = require('fs');
const path = require('path');
const { getSetting, getSettingBool, getSettingNumber, getSettingJson, setSetting } = require('../../database/db');
const { paths } = require('../../config/env');

const DEFAULT_FEEDBACK_CHANNEL = '1465774134989689084';
const DEFAULT_CLIENT_ROLE = '1478579749734449162';
const DEFAULT_SALES_CHANNELS = ['1553743690562932766', '1562112273907196025'];

let genRuntimeRef = null;
const changeListeners = new Set();

function registerGenRuntime(runtime) {
  genRuntimeRef = runtime || null;
}

function getGenRuntime() {
  return genRuntimeRef;
}

function onGenConfigChange(fn) {
  if (typeof fn === 'function') changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

function notifyGenConfigChange(area = 'all') {
  for (const fn of changeListeners) {
    try {
      fn(area);
    } catch {}
  }
}

function getGenDataDir() {
  const dir = process.env.LEARNING_DATA_DIR || path.join(paths.dataDir, 'gen');
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    const fallback = path.resolve('./data/gen');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function parseIdList(val) {
  if (Array.isArray(val)) return val.map((s) => String(s).trim()).filter(Boolean);
  return String(val || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getSettingOrEnvIds(settingKey, envName, fallbackList = []) {
  const raw = getSetting(settingKey, null);
  if (raw !== null && raw !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch {
      return parseIdList(raw);
    }
  }
  const envVal = process.env[envName];
  if (envVal) return parseIdList(envVal);
  return [...fallbackList];
}

function getGenSettings() {
  const envSilence = (process.env.SILENCE_ON_STAFF || 'true') !== 'false';
  const envImgOnly = (process.env.ALLOW_IMAGE_ONLY_FEEDBACK || 'true') !== 'false';
  const envDisclose = (process.env.GEN_DISCLOSE_COUPONS || 'false').toLowerCase() === 'true';

  const deliveryRaw = String(
    getSetting('gen_delivery_mode_override', process.env.MANUAL_DELIVERY_MODE || 'auto') || 'auto'
  )
    .trim()
    .toLowerCase();

  return {
    enabled: getSettingBool('gen_enabled', true),
    supportEnabled: getSettingBool('gen_support_enabled', true),
    salesEnabled: getSettingBool('gen_sales_enabled', true),
    feedbackModEnabled: getSettingBool('gen_feedback_mod_enabled', true),
    allowImageOnlyFeedback: getSettingBool('gen_feedback_allow_image_only', envImgOnly),
    silenceOnStaff: getSettingBool('gen_silence_on_staff', envSilence),
    autoCloseTranscript: getSettingBool('gen_auto_close_transcript', true),
    dailyReviewEnabled: getSettingBool('gen_daily_review_enabled', true),
    discloseCoupons: getSettingBool('gen_disclose_coupons', envDisclose),
    deliveryModeOverride: ['auto', 'automatic', 'manual'].includes(deliveryRaw) ? deliveryRaw : 'auto',
    model: String(getSetting('gen_model', process.env.GEMINI_MODEL || 'gemini-2.5-flash') || 'gemini-2.5-flash').trim(),
    feedbackChannelId: String(
      getSetting('gen_feedback_channel_id', process.env.FEEDBACK_CHANNEL_ID || DEFAULT_FEEDBACK_CHANNEL) || ''
    ).trim(),
    learningChannelId: String(
      getSetting('log_gen_learning_channel_id', process.env.LEARNING_CHANNEL_ID || '') || ''
    ).trim(),
    modLogChannelId: String(getSetting('log_gen_mod_channel_id', '') || '').trim(),
    clientRoleId: String(
      getSetting('gen_client_role_id', process.env.CLIENT_ROLE_ID || DEFAULT_CLIENT_ROLE) || ''
    ).trim(),
    supportChannelIds: getSettingOrEnvIds('gen_support_channel_ids', 'SUPPORT_CHANNEL_IDS', []),
    salesChannelIds: getSettingOrEnvIds('gen_sales_channel_ids', 'SALES_CHANNEL_IDS', DEFAULT_SALES_CHANNELS),
    extraRulesSupport: String(getSetting('gen_extra_rules_support', '') || '').trim(),
    extraRulesSales: String(getSetting('gen_extra_rules_sales', '') || '').trim(),
    reminderSeconds: Math.max(15, getSettingNumber('gen_reminder_seconds', 60)),
    conclusionMinutes: Math.max(1, getSettingNumber('gen_conclusion_minutes', 5)),
    absenceMinutes: Math.max(3, getSettingNumber('gen_absence_minutes', 20)),
    maxRepliesTicket: Math.max(5, getSettingNumber('gen_max_replies_ticket', 25)),
    maxRepliesCart: Math.max(5, getSettingNumber('gen_max_replies_cart', 30)),
  };
}

function updateGenSetting(key, value) {
  setSetting(key, value);
  notifyGenConfigChange('settings');
}

function toggleGenBool(key, defaultVal = true) {
  const next = !getSettingBool(key, defaultVal);
  setSetting(key, next ? 'true' : 'false');
  notifyGenConfigChange('settings');
  return next;
}

// -------------------- CONHECIMENTO (.txt PERSISTENTE EM /data/gen/) --------------------

function resolveKnowledgePaths(kind = 'conhecimento') {
  const filename = kind === 'vendas' ? 'vendas.txt' : 'conhecimento.txt';
  const dataPath = path.join(getGenDataDir(), filename);
  const repoPath = path.join(__dirname, filename);
  return { filename, dataPath, repoPath };
}

function getKnowledgeText(kind = 'conhecimento') {
  const { dataPath, repoPath } = resolveKnowledgePaths(kind);
  try {
    if (fs.existsSync(dataPath)) return fs.readFileSync(dataPath, 'utf8');
    if (fs.existsSync(repoPath)) return fs.readFileSync(repoPath, 'utf8');
  } catch (err) {
    console.error(`[GEN-CONFIG] Erro ao ler ${kind}.txt:`, err.message);
  }
  return '';
}

function hasKnowledgeOverride(kind = 'conhecimento') {
  const { dataPath } = resolveKnowledgePaths(kind);
  return fs.existsSync(dataPath);
}

function saveKnowledgeText(kind = 'conhecimento', rawText = '') {
  const { dataPath } = resolveKnowledgePaths(kind);
  const clean = String(rawText || '').replace(/\r\n/g, '\n').trim() + '\n';
  const tmp = `${dataPath}.tmp`;
  fs.writeFileSync(tmp, clean, 'utf8');
  fs.renameSync(tmp, dataPath);
  notifyGenConfigChange('knowledge');
  return dataPath;
}

function resetKnowledgeToDefault(kind = 'conhecimento') {
  const { dataPath } = resolveKnowledgePaths(kind);
  if (fs.existsSync(dataPath)) {
    fs.unlinkSync(dataPath);
    notifyGenConfigChange('knowledge');
    return true;
  }
  return false;
}

function parseKnowledgeSections(text = '') {
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const preamble = [];
  const sections = [];
  let current = null;

  for (const line of lines) {
    const match = line.match(/^##\s+(.+)$/);
    if (match) {
      if (current) sections.push(current);
      current = { title: match[1].trim(), bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) sections.push(current);

  return {
    preamble: preamble.join('\n').trim(),
    sections: sections.map((s, idx) => ({
      index: idx,
      title: s.title,
      body: s.bodyLines.join('\n').trim(),
    })),
  };
}

function rebuildKnowledgeFromSections(preamble, sections) {
  const blocks = [];
  if (preamble && preamble.trim()) blocks.push(preamble.trim());
  for (const s of sections) {
    blocks.push(`## ${s.title.trim()}\n${String(s.body || '').trim()}`);
  }
  return blocks.join('\n\n').trim() + '\n';
}

function updateKnowledgeSection(kind, sectionIndex, newTitle, newBody) {
  const parsed = parseKnowledgeSections(getKnowledgeText(kind));
  const idx = Number(sectionIndex);
  if (!parsed.sections[idx]) throw new Error('Seção não encontrada.');
  parsed.sections[idx] = {
    index: idx,
    title: String(newTitle || parsed.sections[idx].title).trim(),
    body: String(newBody || '').trim(),
  };
  saveKnowledgeText(kind, rebuildKnowledgeFromSections(parsed.preamble, parsed.sections));
  return parsed.sections[idx];
}

function addKnowledgeSection(kind, title, body) {
  const parsed = parseKnowledgeSections(getKnowledgeText(kind));
  const cleanTitle = String(title || '').trim();
  const cleanBody = String(body || '').trim();
  if (!cleanTitle || !cleanBody) throw new Error('Título e conteúdo da seção são obrigatórios.');
  parsed.sections.push({
    index: parsed.sections.length,
    title: cleanTitle,
    body: cleanBody,
  });
  saveKnowledgeText(kind, rebuildKnowledgeFromSections(parsed.preamble, parsed.sections));
  return parsed.sections[parsed.sections.length - 1];
}

function deleteKnowledgeSection(kind, sectionIndex) {
  const parsed = parseKnowledgeSections(getKnowledgeText(kind));
  const idx = Number(sectionIndex);
  if (!parsed.sections[idx]) return false;
  parsed.sections.splice(idx, 1);
  saveKnowledgeText(kind, rebuildKnowledgeFromSections(parsed.preamble, parsed.sections));
  return true;
}

// -------------------- LIÇÕES / APRENDIZADO (/data/gen/aprendizado.json) --------------------

function getLessonsFilePath() {
  return path.join(getGenDataDir(), 'aprendizado.json');
}

function getSessionsFilePath() {
  return path.join(getGenDataDir(), 'daily_sessions.json');
}

function loadLessonsStore() {
  const fp = getLessonsFilePath();
  if (!fs.existsSync(fp)) return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: '' };
  try {
    const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (!Array.isArray(data.lessons)) return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: '' };
    return {
      version: 1,
      seq: Number(data.seq) || data.lessons.length,
      lessons: data.lessons,
      lastDailyReviewDate: String(data.lastDailyReviewDate || ''),
    };
  } catch {
    return { version: 1, seq: 0, lessons: [], lastDailyReviewDate: '' };
  }
}

function saveLessonsStore(store) {
  const fp = getLessonsFilePath();
  const tmp = `${fp}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
  notifyGenConfigChange('lessons');
}

function listLessons(statusFilter = null) {
  const store = loadLessonsStore();
  if (!statusFilter) return store.lessons;
  return store.lessons.filter((l) => l.status === statusFilter);
}

function addManualLesson({ scope = 'ambos', category = 'manual', title = '', rule = '', authorTag = 'Admin' }) {
  const cleanRule = String(rule || '').trim().slice(0, 400);
  if (!cleanRule) throw new Error('Informe a regra ou lição.');
  const cleanScope = ['suporte', 'vendas', 'ambos'].includes(String(scope).toLowerCase())
    ? String(scope).toLowerCase()
    : 'ambos';
  const cleanTitle = String(title || '').trim().slice(0, 80) || cleanRule.split(/[.!?\n]/)[0].slice(0, 60);

  const store = loadLessonsStore();
  store.seq = (Number(store.seq) || store.lessons.length) + 1;
  const lesson = {
    id: `L-${String(store.seq).padStart(4, '0')}`,
    status: 'approved',
    scope: cleanScope,
    category: String(category || 'manual').trim().slice(0, 30),
    title: cleanTitle,
    rule: cleanRule,
    reason: 'Adicionada via /painel',
    source: 'panel',
    sourceLabel: 'Painel Discord',
    createdAt: new Date().toISOString(),
    reviewedBy: authorTag,
    reviewedAt: new Date().toISOString(),
  };

  store.lessons.push(lesson);
  saveLessonsStore(store);
  return lesson;
}

function setLessonStatus(lessonId, status, reviewerTag = 'Admin') {
  const store = loadLessonsStore();
  const lesson = store.lessons.find((l) => String(l.id).toUpperCase() === String(lessonId).toUpperCase());
  if (!lesson) return null;
  lesson.status = status;
  lesson.reviewedBy = reviewerTag;
  lesson.reviewedAt = new Date().toISOString();
  saveLessonsStore(store);
  return lesson;
}

function removeLessonById(lessonId) {
  const store = loadLessonsStore();
  const idx = store.lessons.findIndex((l) => String(l.id).toUpperCase() === String(lessonId).toUpperCase());
  if (idx === -1) return null;
  const [removed] = store.lessons.splice(idx, 1);
  saveLessonsStore(store);
  return removed;
}

function getGenStatsSummary() {
  const cfg = getGenSettings();
  const store = loadLessonsStore();
  const approved = store.lessons.filter((l) => l.status === 'approved').length;
  const pending = store.lessons.filter((l) => l.status === 'pending').length;

  let pendingSessions = 0;
  try {
    const sp = getSessionsFilePath();
    if (fs.existsSync(sp)) {
      const arr = JSON.parse(fs.readFileSync(sp, 'utf8'));
      if (Array.isArray(arr)) pendingSessions = arr.filter((s) => !s.reviewed).length;
    }
  } catch {}

  const rt = genRuntimeRef;
  return {
    online: Boolean(rt),
    isSeparateBot: Boolean(rt?.isSeparateBot),
    botTag: rt?.botTag || (rt ? 'Online' : 'Standby'),
    activeModel: rt?.activeModel || cfg.model,
    enabled: cfg.enabled,
    approvedLessons: approved,
    pendingLessons: pending,
    pendingSessions,
    lastDailyReviewDate: store.lastDailyReviewDate || 'Nunca',
    knowledgeChars: getKnowledgeText('conhecimento').length,
    salesChars: getKnowledgeText('vendas').length,
  };
}

module.exports = {
  registerGenRuntime,
  getGenRuntime,
  onGenConfigChange,
  notifyGenConfigChange,
  getGenDataDir,
  getGenSettings,
  updateGenSetting,
  toggleGenBool,
  resolveKnowledgePaths,
  getKnowledgeText,
  hasKnowledgeOverride,
  saveKnowledgeText,
  resetKnowledgeToDefault,
  parseKnowledgeSections,
  updateKnowledgeSection,
  addKnowledgeSection,
  deleteKnowledgeSection,
  loadLessonsStore,
  listLessons,
  addManualLesson,
  setLessonStatus,
  removeLessonById,
  getGenStatsSummary,
};