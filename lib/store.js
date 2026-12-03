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
      // Which slide you're on: 'ask' looks at your screen once each time you ask, 'follow' watches it
      slideTracking: ['off', 'ask', 'follow'].includes(s.slideTracking) ? s.slideTracking : 'ask',
      pauseLecture: s.pauseLecture !== false,
      // Open with only the quick-ask bar ready; the window appears from the Dock icon
      startHidden: typeof s.startHidden === 'boolean' ? s.startHidden : this.edition !== 'public',
      updateNotified: s.updateNotified || '', // the last version you were told about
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
    for (const k of ['universityPath', 'provider', 'model', 'colours', 'theme', 'font', 'textSize', 'lastLectureId', 'hiddenLectures', 'autoDeep', 'hotkey', 'answerStyle', 'exams', 'knownLectures', 'modelChosen', 'usage', 'slideTracking', 'pauseLecture', 'startHidden', 'updateNotified']) {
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

  // ---- Conversations: each lecture (or exam scope) can have several chats ----
  // The first chat of a lecture lives in <sha1>.json (where Margin always kept it); later chats live in
  // <sha1>-<chatId>.json. <sha1>.chats.json lists the chats and which one is open.
  _base(id) { return crypto.createHash('sha1').update(id).digest('hex'); }
  _chatsFile(id) { return path.join(this.historyDir, `${this._base(id)}.chats.json`); }

  historyFile(lectureId, chatId) {
    const c = chatId || this.currentChat(lectureId);
    const b = this._base(lectureId);
    return path.join(this.historyDir, c === 'main' ? `${b}.json` : `${b}-${c}.json`);
  }

  _titleOf(messages) {
    const first = messages.find((m) => m.role === 'user' && !m.kind) || messages.find((m) => m.role === 'user');
    const t = String(first?.content || '').replace(/\s+/g, ' ').trim();
    return t.length > 70 ? t.slice(0, 68).trimEnd() + '…' : t || 'Chat';
  }

  readChats(lectureId) {
    try {
      const data = JSON.parse(fs.readFileSync(this._chatsFile(lectureId), 'utf8'));
      if (data && Array.isArray(data.chats)) return data;
    } catch { /* no index yet */ }
    // No index: the lecture has at most its original single conversation
    const legacy = path.join(this.historyDir, `${this._base(lectureId)}.json`);
    if (fs.existsSync(legacy)) {
      const st = fs.statSync(legacy);
      let msgs = [];
      try { msgs = JSON.parse(fs.readFileSync(legacy, 'utf8')).messages || []; } catch { /* unreadable */ }
      return { current: 'main', chats: msgs.length ? [{ id: 'main', title: this._titleOf(msgs), created: msgs[0]?.ts || st.mtimeMs, updated: st.mtimeMs }] : [] };
    }
    return { current: 'main', chats: [] };
  }

  _writeChats(lectureId, data) {
    fs.writeFileSync(this._chatsFile(lectureId), JSON.stringify(data, null, 2));
  }

  currentChat(lectureId) { return this.readChats(lectureId).current || 'main'; }

  listChats(lectureId) {
    return [...this.readChats(lectureId).chats].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  }

  hasChat(lectureId) { return this.readChats(lectureId).chats.length > 0; }

  readHistory(lectureId, chatId) {
    try { return JSON.parse(fs.readFileSync(this.historyFile(lectureId, chatId), 'utf8')).messages || []; } catch { return []; }
  }

  // Every message in every chat of a lecture, plus its quizzes (quiz stats, study plans)
  readAllHistory(lectureId) {
    const all = [];
    for (const c of this.readChats(lectureId).chats) all.push(...this.readHistory(lectureId, c.id));
    for (const q of this.readQuizzes(lectureId)) {
      all.push({ role: 'assistant', kind: 'quiz', quiz: { title: q.title, questions: q.questions }, answers: q.answers || [], ts: q.created });
    }
    return all.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }

  // ---- Quizzes: kept apart from the chats, in <sha1>.quizzes.json ----
  _quizFile(id) { return path.join(this.historyDir, `${this._base(id)}.quizzes.json`); }

  readQuizzes(lectureId) {
    try { return JSON.parse(fs.readFileSync(this._quizFile(lectureId), 'utf8')).quizzes || []; } catch { /* first time */ }
    // Quizzes used to live inside the chats: move them out once
    const quizzes = [];
    for (const chat of this.readChats(lectureId).chats) {
      const msgs = this.readHistory(lectureId, chat.id);
      const keep = [];
      msgs.forEach((m, i) => {
        if (m.kind === 'quiz' && m.quiz?.questions) {
          quizzes.push({ id: `${m.ts || Date.now()}-${quizzes.length}`, title: m.quiz.title || 'Quiz', focus: msgs[i - 1]?.kind === 'quiz-request' ? msgs[i - 1].content : '', created: m.ts || Date.now(), questions: m.quiz.questions, answers: m.answers || [] });
        } else if (m.kind !== 'quiz-request') keep.push(m);
      });
      if (keep.length !== msgs.length) this.writeHistory(lectureId, keep, chat.id);
    }
    this.writeQuizzes(lectureId, quizzes);
    return quizzes;
  }

  _quizData(lectureId) {
    try { return JSON.parse(fs.readFileSync(this._quizFile(lectureId), 'utf8')); } catch { return {}; }
  }

  writeQuizzes(lectureId, quizzes) {
    const carded = this._quizData(lectureId).carded || [];
    fs.writeFileSync(this._quizFile(lectureId), JSON.stringify({ lectureId, quizzes, carded }, null, 2));
  }

  // Questions already turned into flashcards (so they stop being suggested)
  readCarded(lectureId) { return this._quizData(lectureId).carded || []; }
  addCarded(lectureId, keys) {
    const data = this._quizData(lectureId);
    data.carded = [...new Set([...(data.carded || []), ...keys])];
    data.quizzes = data.quizzes || this.readQuizzes(lectureId);
    fs.writeFileSync(this._quizFile(lectureId), JSON.stringify({ lectureId, quizzes: data.quizzes, carded: data.carded }, null, 2));
  }

  writeHistory(lectureId, messages, chatId) {
    const data = this.readChats(lectureId);
    const c = chatId || data.current || 'main';
    fs.writeFileSync(this.historyFile(lectureId, c), JSON.stringify({ lectureId, chatId: c, messages }, null, 2));
    const now = Date.now();
    const i = data.chats.findIndex((x) => x.id === c);
    if (!messages.length) { if (i >= 0) data.chats.splice(i, 1); }
    else if (i >= 0) Object.assign(data.chats[i], { title: this._titleOf(messages), updated: now });
    else data.chats.push({ id: c, title: this._titleOf(messages), created: now, updated: now });
    this._writeChats(lectureId, data);
  }

  // Start a new chat (reusing the open one if it's still empty)
  newChat(lectureId) {
    const data = this.readChats(lectureId);
    if (!this.readHistory(lectureId, data.current).length) return data.current;
    data.current = Date.now().toString(36);
    this._writeChats(lectureId, data);
    return data.current;
  }

  openChat(lectureId, chatId) {
    const data = this.readChats(lectureId);
    if (!data.chats.some((c) => c.id === chatId)) return false;
    data.current = chatId;
    this._writeChats(lectureId, data);
    return true;
  }

  deleteChat(lectureId, chatId) {
    const data = this.readChats(lectureId);
    const c = chatId || data.current;
    try { fs.unlinkSync(this.historyFile(lectureId, c)); } catch { /* nothing saved */ }
    data.chats = data.chats.filter((x) => x.id !== c);
    if (data.current === c) {
      const latest = [...data.chats].sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
      data.current = latest ? latest.id : Date.now().toString(36);
    }
    this._writeChats(lectureId, data);
  }

}

module.exports = { Store };
