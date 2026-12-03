// Settings and per-lecture conversations, saved as small JSON files in the app's data folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { safeStorage } = require('electron');


class Store {
  // edition: 'personal' (built from source; can use your own Claude subscription) or 'public' (API key only)
  constructor(dataDir, edition = 'personal') {
    this.edition = edition;
    this.dataDir = dataDir;
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.historyDir = path.join(dataDir, 'conversations');
    this.cacheDir = path.join(dataDir, 'slide-cache');
    this.deepDir = path.join(dataDir, 'deep-reads');
    fs.mkdirSync(this.historyDir, { recursive: true });
  }

  readSettings() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch { /* first run */ }
    return {
      universityPath: s.universityPath || '',
      // Each edition has exactly one way in: your own copy uses your Claude subscription,
      // the public download uses each person's own API key.
      provider: this.edition === 'public' ? 'apikey' : 'subscription',
      // Haiku answers first; "More detail" steps up to Sonnet, then Opus.
      model: s.modelChosen === 'v2' ? (s.model || 'haiku') : 'haiku',
      modelChosen: s.modelChosen || false,
      colours: s.colours !== false,
      theme: ['system', 'light', 'dark'].includes(s.theme) ? s.theme : 'system',
      font: s.font || 'newyork',
      textSize: ['s', 'm', 'l'].includes(s.textSize) ? s.textSize : 'm',
      apiKeyEnc: s.apiKeyEnc || '',
      lastLectureId: s.lastLectureId || null,
      hiddenLectures: Array.isArray(s.hiddenLectures) ? s.hiddenLectures : [],
      // Full reads send the whole PDF to Claude, so the API-key edition only does them when asked
      autoDeep: typeof s.autoDeep === 'boolean' ? s.autoDeep : this.edition !== 'public',
      usage: s.usage && typeof s.usage === 'object' ? s.usage : null,
      hotkey: typeof s.hotkey === 'string' ? s.hotkey : 'Alt+Space',
      answerStyle: s.answerStyle === 'thoughtful' ? 'thoughtful' : 'fast',
      exams: s.exams && typeof s.exams === 'object' ? s.exams : {},
      knownLectures: Array.isArray(s.knownLectures) ? s.knownLectures : null,
    };
  }

  // Settings as the window sees them: never the key itself, only whether one is saved.
  publicSettings() {
    const { apiKeyEnc, knownLectures, ...rest } = this.readSettings();
    return { ...rest, hasApiKey: !!apiKeyEnc, edition: this.edition };
  }

  saveSettings(patch) {
    const current = this.readSettings();
    const next = { ...current };
    for (const k of ['universityPath', 'provider', 'model', 'colours', 'theme', 'font', 'textSize', 'lastLectureId', 'hiddenLectures', 'autoDeep', 'hotkey', 'answerStyle', 'exams', 'knownLectures', 'modelChosen', 'usage']) {
      if (k in patch) next[k] = patch[k];
    }
    if ('apiKey' in patch) {
      const key = (patch.apiKey || '').trim();
      next.apiKeyEnc = !key ? '' : safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(key).toString('base64')
        : 'plain:' + Buffer.from(key).toString('base64');
    }
    fs.writeFileSync(this.settingsFile, JSON.stringify(next, null, 2));
    return this.publicSettings();
  }

  apiKey() {
    const enc = this.readSettings().apiKeyEnc;
    if (!enc) return '';
    if (enc.startsWith('plain:')) return Buffer.from(enc.slice(6), 'base64').toString();
    try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return ''; }
  }

  historyFile(lectureId) {
    const h = crypto.createHash('sha1').update(lectureId).digest('hex');
    return path.join(this.historyDir, `${h}.json`);
  }

  readHistory(lectureId) {
    try { return JSON.parse(fs.readFileSync(this.historyFile(lectureId), 'utf8')).messages || []; } catch { return []; }
  }

  writeHistory(lectureId, messages) {
    fs.writeFileSync(this.historyFile(lectureId), JSON.stringify({ lectureId, messages }, null, 2));
  }

  clearHistory(lectureId) {
    try { fs.unlinkSync(this.historyFile(lectureId)); } catch { /* nothing saved */ }
  }
}

module.exports = { Store };
