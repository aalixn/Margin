const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, globalShortcut, Notification, screen, nativeImage, Menu, powerMonitor } = require('electron');
const os = require('os');
const { execFile } = require('child_process');
const { Follower, ScreenReader, screenPermission, rankSlides, buildIndex } = require('./lib/follow');
const path = require('path');
const fs = require('fs');
const { Store } = require('./lib/store');
const { scanLibrary } = require('./lib/library');
const { extractSlides, slidesAsPromptText, deepSourceFile, deepFile, readDeep, writeDeep } = require('./lib/slides');
const ai = require('./lib/ai');
const where = require('./lib/where');

let win;
let quickWin = null;
let currentSlide = null; // { contextId, n, auto } — the slide you're looking at, shared by both windows
let follower = null;
let screenReader = null;
let startedHidden = false;
const { LecturePauser } = require('./lib/pause');
const updater = require('./lib/updater');
const lecturePauser = new LecturePauser();
let store;
const running = new Map(); // requestId -> AbortController

// The public download is built with marginEdition "public": it only connects through each person's own
// Anthropic API key. Copies built from source ("personal") can also use your own Claude subscription.
const EDITION = (() => {
  if (process.env.MARGIN_EDITION) return process.env.MARGIN_EDITION;
  try { return require(path.join(app.getAppPath(), 'package.json')).marginEdition || 'personal'; } catch { return 'personal'; }
})();

// Keep each edition's settings, conversations and full reads separate, so the personal app (Margin-solo)
// and the public download can be installed side by side. The personal edition keeps the original folder.
if (!process.env.MARGIN_TEST) {
  app.setPath('userData', path.join(app.getPath('appData'), EDITION === 'public' ? 'Margin Public' : 'Margin'));
}

const SCOPE_PREFIX = 'scope:';
const MAX_SCOPE_CHARS = 900000; // roughly 225k tokens — beyond this, ask the student to hide some lectures

function createWindow(hidden = false) {
  win = new BrowserWindow({
    show: !hidden,
    width: 1200,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: 'Margin',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow', // the sidebar blur rests when Margin isn't the front window
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
  // Keep the fast-start Claude process only while Margin is in use
  win.on('focus', () => { clearTimeout(idleTimer); warmUp(); });
  win.on('blur', scheduleIdle);
  win.on('hide', scheduleIdle);
  win.on('minimize', scheduleIdle);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); shell.openExternal(url); } });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), EDITION === 'public' ? 'public' : 'personal');
  nativeTheme.themeSource = store.readSettings().theme;
  registerIpc();
  // With a quick-ask shortcut set, Margin can open in the background (Settings); the Dock icon shows the window
  const st = store.readSettings();
  startedHidden = st.startHidden && st.hotkey !== 'off' && !process.env.MARGIN_TEST;
  createWindow(startedHidden);
  if (startedHidden) scheduleIdle();
  registerHotkey();
  startWatching();
  setTimeout(warmUp, 1500);
  setTimeout(checkForNewLectures, 4000);
  setTimeout(checkForUpdates, 20000);
  powerMonitor.on('suspend', () => ai.dropSpares());
  powerMonitor.on('lock-screen', () => ai.dropSpares());
  // macOS also sends 'activate' right at launch: ignore that one when opening in the background
  const launchedAt = Date.now();
  app.on('activate', () => {
    if (startedHidden && Date.now() - launchedAt < 2500) return;
    if (!win || win.isDestroyed()) createWindow(); else win.show();
  });
});

app.on('will-quit', () => globalShortcut.unregisterAll());

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

function sendAll(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// Contexts: a single lecture, or a course's exam scope (all lectures not hidden)
// ---------------------------------------------------------------------------
function findContext(id) {
  const settings = store.readSettings();
  const lib = scanLibrary(settings.universityPath);
  if (id.startsWith(SCOPE_PREFIX)) {
    const coursePath = id.slice(SCOPE_PREFIX.length);
    const course = lib.courses.find((c) => c.path === coursePath);
    if (!course) return null;
    const hidden = new Set(settings.hiddenLectures);
    const lectures = course.lectures.filter((l) => !hidden.has(l.id));
    return { id, kind: 'scope', course, lectures };
  }
  for (const course of lib.courses) {
    const lecture = [...course.lectures, ...course.other].find((l) => l.id === id);
    if (lecture) return { id, kind: 'lecture', course, lectures: [lecture] };
  }
  return null;
}

// How much of a lecture you've studied: asked about it, had it fully read, and your best quiz score
const progressCache = new Map(); // lecture id -> { key, value }
function lectureProgress(l, fileTimes) {
  const base = require('crypto').createHash('sha1').update(l.id).digest('hex');
  const deepKey = (() => { try { const f = deepFile(l, store.deepDir); return f && fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0; } catch { return 0; } })();
  const key = `${fileTimes?.get(base) || 0}|${deepKey}`;
  const hit = progressCache.get(l.id);
  if (hit && hit.key === key) return hit.value;
  const value = computeProgress(l);
  progressCache.set(l.id, { key, value });
  return value;
}
function computeProgress(l) {
  let asked = 0;
  let best = null;
  for (const m of store.readAllHistory(l.id)) {
    if (m.role === 'user' && !m.kind) asked++;
    if (m.kind === 'quiz' && Array.isArray(m.answers)) {
      const total = m.quiz.questions.length;
      if (m.answers.filter((a) => a != null).length === total && total) {
        const right = m.quiz.questions.filter((q, i) => m.answers[i] === q.answer).length;
        if (!best || right / total > best.right / best.total) best = { right, total };
      }
    }
  }
  const read = !!readDeep(l, store.deepDir);
  // a third each: asking (3+ questions = full), a full read, and the best quiz score
  const score = Math.min(asked, 3) / 3 / 3 + (read ? 1 / 3 : 0) + (best ? (best.right / best.total) / 3 : 0);
  return { asked, read, best, score: Math.round(score * 100) / 100 };
}

function deepStatus(lecture) {
  if (deepJobs.active?.id === lecture.id || deepJobs.queue.some((j) => j.id === lecture.id)) return 'running';
  return readDeep(lecture, store.deepDir) ? 'done' : 'none';
}

async function buildSources(ctx) {
  const sources = [];
  for (const l of ctx.lectures) {
    const deep = readDeep(l, store.deepDir);
    let text = deep;
    if (!text) {
      try { text = slidesAsPromptText(await extractSlides(l.slidesPath, store.cacheDir)); }
      catch { text = '(Margin could not read this PDF.)'; }
    }
    sources.push({ number: l.number, title: l.title, text, deep: !!deep });
  }
  const chars = sources.reduce((n, s) => n + s.text.length, 0);
  if (chars > MAX_SCOPE_CHARS) {
    throw new Error(`That's more slides than Claude can hold at once (${ctx.lectures.length} lectures). Hide a few lectures in this course and try again.`);
  }
  return sources;
}

async function systemFor(ctx) {
  const sources = await buildSources(ctx);
  return ai.buildSystemPrompt({ course: ctx.course.name, sources, scope: ctx.kind === 'scope' });
}

function aiOptions() {
  const s = store.readSettings();
  return {
    provider: s.provider,
    model: s.model,
    think: s.answerStyle === 'thoughtful',
    apiKey: s.provider === 'apikey' ? store.apiKey() : undefined,
    lean: store.edition === 'public',
    onUsage: recordUsage,
  };
}

// Running token count for the month (API key only), shown in Settings so people can see what they're spending
function recordUsage(u) {
  const month = new Date().toISOString().slice(0, 7);
  const prev = store.readSettings().usage;
  const cur = prev && prev.month === month ? prev : { month, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 };
  cur.input += u.input_tokens || 0;
  cur.output += u.output_tokens || 0;
  cur.cacheRead += u.cache_read_input_tokens || 0;
  cur.cacheWrite += u.cache_creation_input_tokens || 0;
  cur.requests += 1;
  store.saveSettings({ usage: cur });
  sendAll('usage:changed', cur);
}

// Keep a Claude process warm so answers start faster (subscription only)
// After a while away from Margin (sooner on battery), close the waiting Claude process.
// It starts again as soon as you come back, so the first answer is still quick.
let idleTimer = null;
function scheduleIdle() {
  clearTimeout(idleTimer);
  const mins = powerMonitor.isOnBatteryPower?.() ? 3 : 10;
  idleTimer = setTimeout(() => {
    const quickOpen = quickWin && !quickWin.isDestroyed() && quickWin.isVisible();
    if (!(win && !win.isDestroyed() && win.isFocused()) && !quickOpen) ai.dropSpares();
  }, mins * 60 * 1000);
}

function warmUp() {
  const s = store.readSettings();
  if (s.provider === 'subscription') ai.prewarmSpare(s.answerStyle === 'thoughtful', s.model === 'auto');
}

async function describeContext(ctx) {
  const lectures = [];
  for (const l of ctx.lectures) {
    let slideCount = null;
    let lowText = false;
    try {
      const s = await extractSlides(l.slidesPath, store.cacheDir);
      slideCount = s.totalPages;
      lowText = s.lowText;
    } catch { /* unreadable PDF: still list it */ }
    lectures.push({ id: l.id, number: l.number, title: l.title, annotated: !!l.annotatedPath, slideCount, lowText, deep: deepStatus(l) });
  }
  const chatId = store.currentChat(ctx.id);
  return { id: ctx.id, kind: ctx.kind, course: ctx.course.name, lectures, history: store.readHistory(ctx.id, chatId), chatId, chats: store.listChats(ctx.id) };
}

// ---------------------------------------------------------------------------
// Deep reads run one at a time in the background
// ---------------------------------------------------------------------------
const deepJobs = { queue: [], active: null };

function queueDeepRead(lecture) {
  if (deepJobs.active?.id === lecture.id || deepJobs.queue.some((j) => j.id === lecture.id)) return;
  deepJobs.queue.push({ id: lecture.id, lecture });
  sendAll('deep:update', { lectureId: lecture.id, status: 'queued' });
  runDeepQueue();
}

async function runDeepQueue() {
  if (deepJobs.active || !deepJobs.queue.length) return;
  const job = deepJobs.queue.shift();
  const controller = new AbortController();
  deepJobs.active = { ...job, controller };
  const { lecture } = job;
  const settings = store.readSettings();
  try {
    const file = deepSourceFile(lecture);
    const plain = await extractSlides(lecture.slidesPath, store.cacheDir);
    const totalPages = plain.totalPages;
    sendAll('deep:update', { lectureId: lecture.id, status: 'running', progress: 0 });
    let text = '';
    let lastSent = 0;
    await ai.deepRead({
      ...aiOptions(),
      pdfBase64: fs.readFileSync(file).toString('base64'),
      title: lecture.title,
      signal: controller.signal,
      onDelta: (t) => {
        text += t;
        const done = (text.match(/--- Slide \d+ ---/g) || []).length;
        const progress = Math.min(0.99, done / Math.max(totalPages, 1));
        if (progress - lastSent >= 0.02) { lastSent = progress; sendAll('deep:update', { lectureId: lecture.id, status: 'running', progress }); }
      },
    }).then((full) => { if (full && full.length > text.length) text = full; });
    const nums = [...text.matchAll(/--- Slide (\d+) ---/g)].map((x) => parseInt(x[1], 10));
    if (!nums.length) throw new Error('Claude did not return a readable version of these slides. Try again.');
    // If the read stopped early (very long decks), fill in the remaining slides with their plain text.
    const last = Math.max(...nums);
    if (last < plain.pages.length) {
      text = text.replace(/\s*$/, '') + '\n\n' + plain.pages.slice(last).map((p, i) => `--- Slide ${last + i + 1} ---\n${p || '(no text)'}\n(text only; figures not read)`).join('\n\n');
    }
    writeDeep(lecture, store.deepDir, text.trim());
    sendAll('deep:update', { lectureId: lecture.id, status: 'done' });
  } catch (err) {
    if (process.env.MARGIN_TEST) console.log('deep read failed:', err);
    const msg = ai.friendlyError(err, settings.provider);
    sendAll('deep:update', { lectureId: lecture.id, status: msg ? 'error' : 'none', message: msg });
  } finally {
    deepJobs.active = null;
    runDeepQueue();
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function cleanError(err) {
  return new Error(String(err?.message || err));
}

function registerIpc() {
  ipcMain.handle('settings:get', () => ({ ...store.publicSettings(), models: Object.fromEntries(Object.entries(ai.MODELS).map(([k, v]) => [k, v.label])) }));
  ipcMain.handle('apikey:test', async (_e, key) => {
    const apiKey = (key || '').trim() || store.apiKey();
    if (!apiKey) return { ok: false, message: 'Paste your API key first.' };
    try {
      const Anthropic = require('@anthropic-ai/sdk');
      const client = new Anthropic({ apiKey });
      await client.messages.create({ model: ai.MODELS.haiku.api, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] });
      if (key) store.saveSettings({ apiKey: key });
      return { ok: true, settings: store.publicSettings() };
    } catch (err) {
      return { ok: false, message: ai.friendlyError(err, 'apikey') || 'Could not reach Claude.' };
    }
  });

  ipcMain.handle('settings:save', (_e, patch) => {
    delete patch.provider; // fixed by the edition
    if ('universityPath' in patch) patch = { ...patch, knownLectures: null };
    if ('model' in patch) patch = { ...patch, modelChosen: 'v2' };
    const saved = store.saveSettings(patch);
    if ('theme' in patch) nativeTheme.themeSource = saved.theme;
    if ('hotkey' in patch) registerHotkey();
    if ('provider' in patch || 'answerStyle' in patch || 'model' in patch) warmUp();
    if ('universityPath' in patch) { startWatching(); checkForNewLectures(); }
    return saved;
  });

  ipcMain.handle('settings:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose your courses folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const saved = store.saveSettings({ universityPath: r.filePaths[0], knownLectures: null });
    startWatching();
    checkForNewLectures();
    return saved;
  });

  ipcMain.handle('library:scan', () => {
    const lib = scanLibrary(store.readSettings().universityPath);
    // newest change to each lecture's chat/quiz files, so study progress is only recounted when something changed
    const fileTimes = new Map();
    try {
      for (const f of fs.readdirSync(store.historyDir)) {
        const b = f.slice(0, 40);
        const t = fs.statSync(path.join(store.historyDir, f)).mtimeMs;
        if (t > (fileTimes.get(b) || 0)) fileTimes.set(b, t);
      }
    } catch { /* no chats yet */ }
    for (const c of lib.courses) {
      c.scopeId = SCOPE_PREFIX + c.path;
      c.scopeHasChat = store.hasChat(c.scopeId);
      for (const l of [...c.lectures, ...c.other]) {
        l.hasChat = store.hasChat(l.id);
        l.progress = lectureProgress(l, fileTimes);
      }
    }
    setImmediate(checkForNewLectures); // fallback for when folder watching misses something
    return lib;
  });

  ipcMain.handle('context:open', async (_e, id) => {
    const ctx = findContext(id);
    if (!ctx) throw new Error('That lecture could not be found. It may have been moved or renamed.');
    store.saveSettings({ lastLectureId: id });
    return describeContext(ctx);
  });


  // "Show me where": match answer text to slides (on this Mac, no Claude call)
  const whereIndexes = new Map();
  const whereIndexFor = async (contextId) => {
    const ctx = findContext(contextId);
    if (!ctx || ctx.kind !== 'lecture') return null;
    const l = ctx.lectures[0];
    let st;
    try { st = fs.statSync(l.slidesPath); } catch { return null; }
    const deep = readDeep(l, store.deepDir);
    const key = `${l.id}|${st.mtimeMs}|${deep ? deep.length : 0}`;
    if (whereIndexes.get(l.id)?.key === key) return whereIndexes.get(l.id).index;
    const slides = await extractSlides(l.slidesPath, store.cacheDir);
    let pages = slides.pages.slice();
    if (deep) pages = where.splitDeep(deep, slides.totalPages).map((d, i) => `${d}\n${pages[i] || ''}`);
    const index = where.buildIndex(pages);
    whereIndexes.set(l.id, { key, index });
    return index;
  };
  ipcMain.handle('where:answer', async (_e, { contextId, text }) => {
    const index = await whereIndexFor(contextId).catch(() => null);
    return index ? where.slidesForAnswer(index, String(text || '')) : [];
  });
  ipcMain.handle('where:text', async (_e, { contextId, text }) => {
    const index = await whereIndexFor(contextId).catch(() => null);
    return index ? where.slideForText(index, String(text || '')) : null;
  });

  // Search across every chat and every slide (⌘⇧F)
  ipcMain.handle('search', async (_e, query) => {
    const terms = String(query || '').toLowerCase().split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
    if (!terms.length) return { chats: [], slides: [] };
    const has = (text) => { const low = text.toLowerCase(); return terms.every((t) => low.includes(t)); };
    const snippet = (text) => {
      const flat = text.replace(/\s+/g, ' ').trim();
      const at = Math.max(0, flat.toLowerCase().indexOf(terms[0]));
      const start = Math.max(0, at - 70);
      return (start ? '…' : '') + flat.slice(start, start + 190) + (start + 190 < flat.length ? '…' : '');
    };
    const plain = (t) => String(t || '').replace(/<\/?(lec|add)>/g, '').replace(/[*_#>`|]/g, '');
    const lib = scanLibrary(store.readSettings().universityPath);
    const chats = [];
    const slideHits = [];
    for (const course of lib.courses) {
      const places = [
        { id: SCOPE_PREFIX + course.path, title: 'Exam scope', number: null, lecture: null },
        ...[...course.lectures, ...course.other].map((l) => ({ id: l.id, title: l.title, number: l.number, lecture: l })),
      ];
      for (const p of places) {
        for (const chat of store.listChats(p.id)) {
          if (chats.length >= 60) break;
          store.readHistory(p.id, chat.id).forEach((m, i) => {
            const text = plain(m.quote ? `${m.quote} ${m.content}` : m.content);
            if (chats.length < 60 && has(text)) chats.push({ contextId: p.id, chatId: chat.id, chatTitle: chat.title, index: i, role: m.role, ts: m.ts, course: course.name, number: p.number, title: p.title, snippet: snippet(text) });
          });
        }
        if (p.lecture && slideHits.length < 60) {
          try {
            const s = await extractSlides(p.lecture.slidesPath, store.cacheDir);
            s.pages.forEach((page, i) => {
              if (slideHits.length < 60 && page && has(page)) slideHits.push({ contextId: p.id, n: i + 1, course: course.name, number: p.number, title: p.title, snippet: snippet(page) });
            });
          } catch { /* unreadable PDF */ }
        }
      }
    }
    chats.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    return { chats, slides: slideHits };
  });

  // Several chats per lecture
  ipcMain.handle('chats:new', async (_e, id) => {
    const ctx = findContext(id);
    if (!ctx) throw new Error('Lecture not found.');
    store.newChat(id);
    sendAll('history:changed', { contextId: id, from: _e.sender.id });
    return describeContext(ctx);
  });
  ipcMain.handle('chats:open', async (_e, { id, chatId }) => {
    const ctx = findContext(id);
    if (!ctx) throw new Error('Lecture not found.');
    store.openChat(id, chatId);
    return describeContext(ctx);
  });
  ipcMain.handle('chats:delete', async (_e, { id, chatId }) => {
    const ctx = findContext(id);
    if (!ctx) throw new Error('Lecture not found.');
    store.deleteChat(id, chatId);
    return describeContext(ctx);
  });

  ipcMain.handle('lecture:reveal', (_e, id) => {
    const ctx = findContext(id);
    if (ctx?.kind === 'lecture') shell.showItemInFolder(ctx.lectures[0].slidesPath);
    else if (ctx) shell.openPath(ctx.course.path);
  });

  ipcMain.handle('deep:start', (_e, ids) => {
    for (const id of ids) {
      const ctx = findContext(id);
      if (ctx?.kind === 'lecture') queueDeepRead(ctx.lectures[0]);
    }
    return true;
  });

  ipcMain.handle('ask', async (event, { requestId, contextId, question, kind, model: modelOverride, replaceIndex, images, depth, quote, screenShot }) => {
    const ctx = findContext(contextId);
    if (!ctx) throw new Error('Lecture not found.');
    let display = question;
    quote = typeof quote === 'string' ? quote.replace(/\s+/g, ' ').trim().slice(0, 1500) : '';
    if (quote) question = `About this part of your earlier answer: "${quote}"\n\n${question}`;
    if (kind === 'plan') {
      const plan = buildPlanQuestion(ctx);
      if (!plan) throw new Error('Set an exam date for this course first.');
      question = plan.question;
      display = plan.display;
    }
    const opts = aiOptions();
    if (modelOverride && ai.MODELS[modelOverride]) opts.model = modelOverride;
    images = (Array.isArray(images) ? images : []).filter((i) => i && /^image\/(jpeg|png|gif|webp)$/.test(i.mediaType) && typeof i.data === 'string' && i.data.length < 7_000_000).slice(0, 4);
    // screenShot: Margin couldn't tell which slide you're on, so the first image is your screen instead
    screenShot = !!screenShot && images.length > 0;
    const slideN = !screenShot && kind !== 'plan' && ctx.kind === 'lecture' && currentSlide?.contextId === contextId ? currentSlide.n : null;
    const chatId = store.currentChat(contextId); // answers land in the chat they were asked in
    const fullHistory = store.readHistory(contextId, chatId);
    // "More detail" re-answers an earlier question with a stronger model, replacing that answer
    const replacing = Number.isInteger(replaceIndex) && fullHistory[replaceIndex]?.role === 'assistant' && fullHistory[replaceIndex - 1]?.role === 'user';
    const history = replacing ? fullHistory.slice(0, replaceIndex - 1) : fullHistory;
    const send = (channel, payload) => { if (!event.sender.isDestroyed()) event.sender.send(channel, { requestId, ...payload }); };

    const controller = new AbortController();
    running.set(requestId, controller);
    let answer = '';
    let usedModel = null;
    let usedTokens = null;
    try {
      const system = await systemFor(ctx);
      await ai.ask({
        ...opts,
        system,
        history,
        question,
        images,
        depth: kind === 'plan' || depth === 'full' ? 'full' : 'brief',
        slideNote: slideN ? `[I'm looking at slide ${slideN} of this lecture right now (its content is under "--- Slide ${slideN} ---"). "This slide", "this" or "here" means that slide. Don't mention the slide number in your answer.]`
          : screenShot ? '[The first image is a screenshot of my screen right now: the lecture slide I\'m looking at is on it (in my notes app or a lecture recording). "This slide", "this" or "here" means that slide; find it in the lecture and answer from it. Don\'t mention the screenshot.]' : null,
        signal: controller.signal,
        onModel: (mdl) => { usedModel = mdl; send('ask:model', { model: mdl }); },
        onUsage: (u) => { recordUsage(u); usedTokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0); },
        onDelta: (text) => { answer += text; send('ask:delta', { text }); },
      });
      send('ask:done', { model: usedModel, tokens: usedTokens });
    } catch (err) {
      const msg = ai.friendlyError(err, opts.provider);
      if (msg) send('ask:error', { message: msg });
      else send('ask:done', { stopped: true });
    } finally {
      running.delete(requestId);
      if (answer.trim()) {
        const now = Date.now();
        const entry = { role: 'assistant', content: answer, ts: now, model: usedModel, ...(usedTokens ? { tokens: usedTokens } : {}) };
        if (replacing) {
          const latest = store.readHistory(contextId, chatId);
          latest[replaceIndex] = entry;
          store.writeHistory(contextId, latest, chatId);
        } else {
          const userEntry = { role: 'user', content: display, ts: now };
          if (images.length) userEntry.images = images.map((i) => i.thumb).filter(Boolean);
          if (slideN) userEntry.slide = slideN;
          if (quote) userEntry.quote = quote;
          store.writeHistory(contextId, [...history, userEntry, entry], chatId);
        }
        sendAll('history:changed', { contextId, chatId, from: event.sender.id });
      }
    }
    return true;
  });

  ipcMain.handle('ask:stop', (_e, requestId) => { running.get(requestId)?.abort(); return true; });

  ipcMain.handle('quiz', async (_e, { requestId, contextId, count, focus: focusText }) => {
    const ctx = findContext(contextId);
    if (!ctx) throw new Error('Lecture not found.');
    const opts = aiOptions();
    const controller = new AbortController();
    running.set(requestId, controller);
    try {
      const system = await systemFor(ctx);
      const history = store.readHistory(contextId); // the open chat, so "quiz me on this" knows what "this" is
      const focus = focusText || (ctx.kind === 'scope' ? 'all of the lectures in scope, spread across them' : 'this lecture');
      const quiz = await ai.quiz({ ...opts, system, history, count, focus, signal: controller.signal });
      const entry = { id: `${Date.now()}`, title: quiz.title || 'Quiz', focus: focusText ? 'On one answer' : '', created: Date.now(), questions: quiz.questions, answers: [] };
      store.writeQuizzes(contextId, [entry, ...store.readQuizzes(contextId)]);
      return entry;
    } catch (err) {
      const msg = ai.friendlyError(err, opts.provider);
      throw cleanError(msg || 'Stopped.');
    } finally {
      running.delete(requestId);
    }
  });

  ipcMain.handle('quizzes:list', (_e, contextId) => store.readQuizzes(contextId));

  ipcMain.handle('quizzes:delete', (_e, { contextId, quizId }) => {
    store.writeQuizzes(contextId, store.readQuizzes(contextId).filter((q) => q.id !== quizId));
    return store.readQuizzes(contextId);
  });

  // "Retry what I missed": the questions whose latest attempt was wrong, options reshuffled. No Claude call.
  const missedQuestions = (quizzes) => {
    const latest = new Map();
    for (const qz of [...quizzes].sort((a, b) => (a.created || 0) - (b.created || 0))) {
      qz.questions.forEach((q, i) => { if (qz.answers?.[i] != null) latest.set(q.q, { q, right: qz.answers[i] === q.answer }); });
    }
    return [...latest.values()].filter((x) => !x.right).map((x) => x.q);
  };
  // Questions you've got wrong at least twice (and haven't made cards for yet)
  const qKey = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  ipcMain.handle('quizzes:troubles', (_e, contextId) => {
    const carded = new Set(store.readCarded(contextId));
    const seen = new Map();
    for (const qz of store.readQuizzes(contextId)) {
      qz.questions.forEach((q, i) => {
        const a = qz.answers?.[i];
        if (a == null) return;
        const k = qKey(q.q);
        const v = seen.get(k) || { key: k, q: q.q, answer: q.options[q.answer], explanation: q.explanation || '', misses: 0 };
        if (a !== q.answer && a !== -1) v.misses++; // "I don't know" isn't a wrong answer
        seen.set(k, v);
      });
    }
    return [...seen.values()].filter((v) => v.misses >= 2 && !carded.has(v.key)).sort((a, b) => b.misses - a.misses);
  });
  ipcMain.handle('quizzes:carded', (_e, { contextId, keys }) => { store.addCarded(contextId, (keys || []).map(qKey)); return true; });

  ipcMain.handle('quizzes:missedCount', (_e, contextId) => missedQuestions(store.readQuizzes(contextId)).length);
  ipcMain.handle('quizzes:retry', (_e, contextId) => {
    const quizzes = store.readQuizzes(contextId);
    const missed = missedQuestions(quizzes).slice(-10);
    if (!missed.length) throw new Error('Nothing to retry: you haven’t missed any questions yet.');
    const questions = missed.map((q) => {
      const order = q.options.map((_, i) => i).sort(() => Math.random() - 0.5);
      return { ...q, options: order.map((i) => q.options[i]), answer: order.indexOf(q.answer) };
    });
    const entry = { id: `${Date.now()}`, title: 'Retry: questions you missed', focus: 'Retry', created: Date.now(), questions, answers: [] };
    store.writeQuizzes(contextId, [entry, ...quizzes]);
    return entry;
  });

  // AnkiPapers (personal edition only): cards go to the paper inside Anki through the add-on's bridge
  // Not part of the public download at all
  const cards = store.edition === 'public' ? null : require('./lib/cards');
  const bridgeDir = path.join(store.dataDir, 'ankipapers');
  const cardPaperFor = (contextId) => {
    if (!cards) return null;
    const ctx = findContext(contextId);
    if (!ctx || ctx.kind !== 'lecture') return null;
    const n = ctx.lectures[0].number;
    const note = cards.findCardNote(ctx.course.path, n);
    const paper = cards.findPaper(cards.readSnapshot(bridgeDir), ctx.course.name, n, note?.name);
    return paper ? { ctx, paper, note } : null;
  };
  const plainAnswer = (t) => String(t || '').replace(/<\/?(lec|add)>/g, '').trim();

  ipcMain.handle('cards:note', (_e, contextId) => {
    const found = cardPaperFor(contextId);
    return found ? { name: found.paper.title.trim(), count: cards.existingCards(found.paper.content || '').count } : null;
  });

  ipcMain.handle('cards:suggest', async (_e, { requestId, contextId, question, answer }) => {
    const found = cardPaperFor(contextId);
    if (!found) throw new Error('No Anki Papers paper found for this lecture.');
    const { ctx, paper, note } = found;
    const text = paper.content || '';
    const sections = cards.headings(text).filter((h) => h.level >= 2).map((h) => h.text);
    const opts = aiOptions();
    const controller = new AbortController();
    if (requestId) running.set(requestId, controller);
    try {
      const system = await systemFor(ctx);
      const out = await cards.draftCards(ai.callClaude, {
        ...opts, system, signal: controller.signal,
        question: String(question || '').slice(0, 2000), answer: plainAnswer(answer).slice(0, 12000),
        sections, existing: cards.existingCards(text).text, images: cards.slideImages(note, ctx.lectures[0].number),
      });
      const drafts = out.map((c) => cards.normalizeCard(c, note, sections)).filter(Boolean);
      return { note: paper.title.trim(), sections, cards: drafts, images: slideThumbs(note, ctx.lectures[0].number) };
    } catch (err) {
      const msg = ai.friendlyError(err, opts.provider);
      throw cleanError(msg || 'Stopped.');
    } finally {
      if (requestId) running.delete(requestId);
    }
  });

  // Small previews of this lecture's slide pictures, for the card editor
  const slideThumbs = (note, n) => {
    const out = {};
    for (const name of cards.slideImages(note, n)) {
      try {
        const img = nativeImage.createFromPath(path.join(note.dir, 'slides', name));
        if (!img.isEmpty()) out[name] = img.resize({ width: 220 }).toDataURL();
      } catch { /* skip */ }
    }
    return out;
  };

  // items: [{ section, block }] — one request per item; waits for the add-on to apply them
  ipcMain.handle('cards:add', async (_e, { contextId, items }) => {
    const found = cardPaperFor(contextId);
    if (!found) throw new Error('No Anki Papers paper found for this lecture.');
    const { paper, note } = found;
    const sections = cards.headings(paper.content || '').map((h) => h.text);
    const queued = [];
    const stamp = Date.now();
    for (const [i, it] of (Array.isArray(items) ? items : []).entries()) {
      const { block } = cards.cleanBlock(it.block, note);
      const added = cards.countCards(block);
      if (!added) { queued.push({ error: 'This card is empty.' }); continue; }
      // the add-on applies requests in file-name order, so keep the order they're shown in
      const id = `${stamp}-${String(i).padStart(3, '0')}-${require('crypto').randomUUID().slice(0, 8)}`;
      const section = it.section && sections.includes(it.section) ? it.section : null;
      cards.queueCards(bridgeDir, { id, paper_id: paper.id, paper_title: paper.title, section, block, base_dir: note?.dir || '', created: Date.now() });
      queued.push({ id, added, section: section || cards.NEW_SECTION });
    }
    const results = [];
    const deadline = Date.now() + 10000;
    for (const q of queued) {
      if (!q.id) { results.push({ ok: false, error: q.error }); continue; }
      const r = await cards.waitForResult(bridgeDir, q.id, Math.max(500, deadline - Date.now()));
      if (!r) results.push({ ok: true, queued: true, added: q.added, section: q.section });
      else if (!r.ok) results.push({ ok: false, error: `Anki Papers couldn’t add it: ${r.error || 'unknown error'}` });
      else results.push({ ok: true, added: q.added, section: q.section });
    }
    return { note: paper.title.trim(), results };
  });

  // The open lecture's current chat as question/answer pairs, for flipping back in the quick-ask bar
  ipcMain.handle('update:status', () => updateReady);
  ipcMain.handle('update:restart', () => restartForUpdate());
  ipcMain.handle('quick:history', (_e, id) => {
    if (!id || !findContext(id)) return [];
    const msgs = store.readHistory(id, store.currentChat(id));
    const pairs = [];
    for (let i = 1; i < msgs.length; i++) {
      if (msgs[i].role === 'assistant' && msgs[i - 1].role === 'user') pairs.push({ q: msgs[i - 1].content, a: msgs[i].content, ts: msgs[i].ts || null });
    }
    return pairs.slice(-30);
  });
  ipcMain.handle('quick:context', async () => {
    const id = store.readSettings().lastLectureId;
    const ctx = id && findContext(id);
    if (!ctx) return null;
    const label = ctx.kind === 'scope'
      ? `${ctx.course.name.split(' - ')[0]} · Exam scope`
      : `${ctx.lectures[0].number != null ? ctx.lectures[0].number + '. ' : ''}${ctx.lectures[0].title}`;
    const slide = ctx.kind === 'lecture' && currentSlide?.contextId === id ? currentSlide.n : null;
    return { id, label, slide };
  });

  // ---------- Screenshots ----------
  ipcMain.handle('capture:region', async (event) => {
    if (process.platform !== 'darwin') throw new Error('Screenshots are only available on macOS.');
    const fromQuick = quickWin && !quickWin.isDestroyed() && event.sender === quickWin.webContents;
    const file = path.join(os.tmpdir(), `margin-capture-${Date.now()}.png`);
    // Step out of the way so you can select what's behind Margin
    if (fromQuick) quickWin.hide(); else if (win && !win.isDestroyed()) win.hide();
    await new Promise((r) => setTimeout(r, 150));
    await new Promise((resolve) => execFile('screencapture', ['-i', '-x', file], () => resolve()));
    if (fromQuick) { quickWin.show(); quickWin.focus(); } else if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    if (!fs.existsSync(file)) return null; // cancelled with Esc
    try { return imageForClaude(nativeImage.createFromPath(file)); } finally { fs.unlink(file, () => {}); }
  });
  ipcMain.handle('image:prepare', (_e, dataUrl) => imageForClaude(nativeImage.createFromDataURL(dataUrl)));

  // ---------- Dictation (macOS's own) ----------
  ipcMain.handle('dictation:start', () => {
    if (process.platform === 'darwin') { try { Menu.sendActionToFirstResponder('startDictation:'); return true; } catch { return false; } }
    return false;
  });

  // ---------- Slides you're looking at ----------
  ipcMain.handle('lecture:pdf', (_e, id) => {
    const ctx = findContext(id);
    if (!ctx || ctx.kind !== 'lecture') return null;
    return fs.readFileSync(ctx.lectures[0].slidesPath);
  });
  ipcMain.handle('slide:get', () => currentSlide);
  ipcMain.handle('slide:set', (_e, { contextId, n }) => setCurrentSlide(contextId, n, false));
  ipcMain.handle('follow:start', async (_e, contextId) => {
    const ctx = findContext(contextId);
    if (!ctx || ctx.kind !== 'lecture') return { status: 'off' };
    const pages = (await extractSlides(ctx.lectures[0].slidesPath, store.cacheDir)).pages;
    if (!follower) {
      follower = new Follower({
        getMaskWindows: marginWindowRects,
        onSlide: (n) => setCurrentSlide(follower.contextId, n, true),
        onStatus: (status) => sendAll('follow:status', { status }),
        debugDir: store.dataDir,
      });
    }
    follower.contextId = contextId;
    await follower.start(pages);
    return { status: follower.status };
  });
  // Look at the screen once (when you ask) and jump to the slide you're on, in any lecture of the course
  ipcMain.handle('screen:prepare', (_e, contextId) => { const ctx = findContext(contextId); if (ctx?.kind === 'lecture') courseIndex(ctx.course).catch(() => {}); return true; });
  ipcMain.handle('screen:sync', async (event, contextId) => {
    const ctx = findContext(contextId);
    if (!ctx || ctx.kind !== 'lecture') return { skipped: true };
    const perm = screenPermission();
    if (perm === 'denied' || perm === 'restricted') return { error: 'permission' };
    screenReader ||= new ScreenReader({ getMaskWindows: marginWindowRects });
    const [shots, index] = await Promise.all([screenReader.captureAll(), courseIndex(ctx.course)]);
    const visible = shots.filter((x) => x.visible > 0.15);
    const log = { time: new Date().toISOString(), permission: perm, displays: shots.map((x) => Math.round(x.visible * 100) + '% visible') };
    const finish = (result) => { try { fs.writeFileSync(path.join(store.dataDir, 'screen-check.json'), JSON.stringify({ ...log, result: { ...result, image: result.image ? '(screenshot sent to Claude)' : undefined } }, null, 1)); } catch {} return result; };
    if (!visible.length) return finish({ hidden: true }); // Margin covers the whole screen
    let best = null;
    for (const shot of visible.slice(0, 2)) {
      const text = await screenReader.ocr(shot.img.toPNG());
      const ranked = rankSlides(index.index, text);
      log.words = (log.words || 0) + text.split(/\s+/).filter(Boolean).length;
      if (ranked[0] && (!best || ranked[0].score > best.ranked[0].score)) best = { shot, ranked };
    }
    const top = best?.ranked[0];
    const second = best?.ranked[1];
    let pick = top;
    // A near-tie with a slide from the lecture you already have open goes to that lecture
    if (top && index.slides[top.i].lectureId !== contextId) {
      const here = best.ranked.find((r) => index.slides[r.i].lectureId === contextId);
      if (here && here.score >= top.score - 0.05) pick = here;
    }
    const margin = top ? top.score - (second?.score || 0) : 0;
    const confident = pick && pick.score >= 0.4 && (margin >= 0.08 || pick.score >= 0.65 || pick !== top);
    log.best = best ? best.ranked.slice(0, 3).map((r) => ({ ...index.slides[r.i], score: +r.score.toFixed(2) })) : [];
    if (!confident) {
      const image = imageForClaude((best?.shot || visible[0]).img);
      return finish(image ? { unsure: true, image } : { unsure: true });
    }
    const { lectureId, n } = index.slides[pick.i];
    if (lectureId !== contextId) {
      store.saveSettings({ lastLectureId: lectureId });
      if (win && !win.isDestroyed() && event.sender !== win.webContents) win.webContents.send('context:switch', { contextId: lectureId });
    }
    setCurrentSlide(lectureId, n, true);
    return finish({ contextId: lectureId, n, switched: lectureId !== contextId });
  });
  ipcMain.handle('follow:stop', () => { follower?.stop(); return true; });
  ipcMain.handle('follow:openSettings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
  ipcMain.handle('quick:resize', (_e, height, tall) => {
    if (!quickWin || quickWin.isDestroyed()) return;
    const [w] = quickWin.getSize();
    // Card drafts get most of the screen's height; answers stay compact
    const max = tall ? Math.round(screen.getDisplayMatching(quickWin.getBounds()).workArea.height * 0.85) : 560;
    quickWin.setSize(w, Math.max(60, Math.min(Math.round(height), max)), false);
  });
  ipcMain.handle('quick:hide', () => hideQuick());
  ipcMain.handle('hotkey:status', () => ({ key: store.readSettings().hotkey, registered: !!currentHotkey }));
  ipcMain.handle('hotkey:pause', (_e, paused) => {
    // While recording a new shortcut, let the keys through to the settings window
    if (paused) { globalShortcut.unregisterAll(); currentHotkey = null; } else registerHotkey();
  });
  ipcMain.handle('quick:openMain', () => { hideQuick(true); if (!win || win.isDestroyed()) createWindow(); win.show(); win.focus(); });

  ipcMain.handle('quiz:answer', (_e, { contextId, quizId, answers }) => {
    const quizzes = store.readQuizzes(contextId);
    const q = quizzes.find((x) => x.id === quizId);
    if (!q) return false;
    q.answers = answers;
    store.writeQuizzes(contextId, quizzes);
    return true;
  });
}


// ---------------------------------------------------------------------------
// Quick ask: a floating bar on a global hotkey, over whatever you're watching
// ---------------------------------------------------------------------------
let quickReturnToOtherApp = false;

function createQuickWindow() {
  quickWin = new BrowserWindow({
    width: 680,
    height: 84,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    transparent: true,
    backgroundColor: '#00000000',
    vibrancy: 'popover',
    visualEffectState: 'active',
    roundedCorners: true,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  quickWin.setAlwaysOnTop(true, 'floating');
  quickWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  quickWin.loadFile(path.join(__dirname, 'renderer', 'quick.html'));
  quickWin.on('blur', () => { /* stays open until Esc or the hotkey, so you can click back to the video */ });
  quickWin.on('closed', () => { quickWin = null; });
}

function showQuick() {
  if (!quickWin || quickWin.isDestroyed()) createQuickWindow();
  const focused = BrowserWindow.getFocusedWindow();
  quickReturnToOtherApp = !focused; // Margin wasn't in front: give focus back to the video when done
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width, height } = display.workArea;
  const [w] = quickWin.getSize();
  quickWin.setPosition(Math.round(x + (width - w) / 2), Math.round(y + height * 0.14));
  const reveal = () => {
    quickWin.show(); quickWin.focus(); quickWin.webContents.send('quick:shown');
    // Pause the lecture in the background, so the bar itself opens instantly
    if (store.readSettings().pauseLecture) lecturePauser.pause().then((apps) => { if (quickWin && !quickWin.isDestroyed() && quickWin.isVisible()) quickWin.webContents.send('quick:paused', { apps }); });
  };
  if (quickWin.webContents.isLoading()) quickWin.webContents.once('did-finish-load', reveal); else reveal();
}

function hideQuick(keepFocus) {
  if (!quickWin || quickWin.isDestroyed() || !quickWin.isVisible()) return;
  quickWin.hide();
  if (!keepFocus && quickReturnToOtherApp && process.platform === 'darwin') app.hide();
  // Play the lecture again (not when you jump to the main window to read more)
  if (!keepFocus) lecturePauser.resume();
}

let currentHotkey = null;
function registerHotkey() {
  if (currentHotkey) { try { globalShortcut.unregister(currentHotkey); } catch { /* ignore */ } currentHotkey = null; }
  const key = store.readSettings().hotkey;
  if (!key || key === 'off') return;
  let ok = false;
  try { ok = globalShortcut.register(key, () => {
    if (quickWin && !quickWin.isDestroyed() && quickWin.isVisible()) hideQuick();
    else showQuick();
  }); } catch { ok = false; }
  if (ok) currentHotkey = key;
  return ok;
}

// ---------------------------------------------------------------------------
// New slides: watch the courses folder and notice lectures that weren't there before
// ---------------------------------------------------------------------------
let watcher = null;
let watchTimer = null;

function startWatching() {
  try { watcher?.close(); } catch { /* ignore */ }
  watcher = null;
  const root = store.readSettings().universityPath;
  if (!root || !fs.existsSync(root)) return;
  try {
    watcher = fs.watch(root, { recursive: true }, (_type, name) => {
      if (name && !/\.pdf$/i.test(name)) return;
      clearTimeout(watchTimer);
      // Wait for iCloud / downloads to finish writing the file
      watchTimer = setTimeout(() => { sendAll('library:changed', {}); checkForNewLectures(); }, 5000);
    });
  } catch { /* watching isn't available; new slides are still picked up when the window is focused */ }
}

function allLectureIds(lib) {
  const items = [];
  for (const c of lib.courses) {
    for (const l of c.lectures) items.push({ id: l.id, number: l.number, title: l.title, course: c.name, lecture: l, numbered: true });
    for (const l of c.other) items.push({ id: l.id, number: null, title: l.title, course: c.name, lecture: l, numbered: false });
  }
  return items;
}

function checkForNewLectures() {
  const settings = store.readSettings();
  const lib = scanLibrary(settings.universityPath);
  if (!lib.courses?.length) return;
  const items = allLectureIds(lib);
  if (!settings.knownLectures) { // first look at this folder: everything already there counts as known
    store.saveSettings({ knownLectures: items.map((i) => i.id) });
    return;
  }
  const known = new Set(settings.knownLectures);
  const fresh = items.filter((i) => !known.has(i.id));
  if (!fresh.length) return;
  store.saveSettings({ knownLectures: [...known, ...fresh.map((i) => i.id)] });
  const autoRead = settings.autoDeep;
  if (autoRead) fresh.filter((i) => i.numbered).forEach((i) => queueDeepRead(i.lecture));
  sendAll('library:new', { items: fresh.map(({ id, number, title, course, numbered }) => ({ id, number, title, course, numbered })), autoRead });
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused && Notification.isSupported()) {
    const first = fresh[0];
    const n = new Notification({
      title: fresh.length === 1 ? 'New lecture in Margin' : `${fresh.length} new lectures in Margin`,
      body: `${first.number != null ? first.number + '. ' : ''}${first.title} · ${first.course.split(' - ')[0]}${autoRead ? ' — reading figures now' : ''}`,
      silent: true,
    });
    n.on('click', () => { if (!win || win.isDestroyed()) createWindow(); win.show(); win.focus(); win.webContents.send('open-context', first.id); });
    n.show();
  }
}

// ---------------------------------------------------------------------------
// Exam countdown: today's study plan
// ---------------------------------------------------------------------------
function daysUntil(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const exam = new Date(y, mo - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((exam - today) / 86400000);
}

function quizStats(history) {
  return history
    .filter((m) => m.kind === 'quiz' && Array.isArray(m.answers) && m.answers.some((a) => a != null))
    .map((m) => {
      const answered = m.answers.filter((a) => a != null).length;
      const right = m.quiz.questions.filter((q, i) => m.answers[i] === q.answer).length;
      const missed = m.quiz.questions.filter((q, i) => m.answers[i] != null && m.answers[i] !== q.answer).map((q) => q.q);
      return { right, answered, missed, when: m.ts ? new Date(m.ts).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : '' };
    });
}

function buildPlanQuestion(ctx) {
  if (ctx.kind !== 'scope') return null;
  const exam = store.readSettings().exams[ctx.course.path];
  if (!exam?.date) return null;
  const days = daysUntil(exam.date);
  const name = exam.name || 'exam';
  const examDate = new Date(exam.date + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  const today = new Date().toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });

  const lines = ctx.lectures.map((l) => {
    const h = store.readAllHistory(l.id);
    const asked = h.filter((m) => m.role === 'user' && !m.kind).length;
    const quizzes = quizStats(h);
    const quizText = quizzes.length ? quizzes.map((q) => `${q.right}/${q.answered}${q.when ? ' on ' + q.when : ''}`).join(', ') : 'none yet';
    const missed = quizzes.flatMap((q) => q.missed).slice(-4);
    return `- ${l.number != null ? l.number + '. ' : ''}${l.title}: ${readDeep(l, store.deepDir) ? 'fully read' : 'text only'}; questions I've asked: ${asked}; quiz scores: ${quizText}${missed.length ? `; recently missed: ${missed.map((x) => `"${x}"`).join(' ')}` : ''}`;
  });
  const scopeQuizzes = quizStats(store.readAllHistory(ctx.id));
  const scopeMissed = scopeQuizzes.flatMap((q) => q.missed).slice(-6);

  const question = `Today is ${today}. My ${name} is on ${examDate}, ${days === 0 ? 'which is today' : days === 1 ? 'which is tomorrow' : `${days} days from now`}.

Here is where I stand on each lecture in scope:
${lines.join('\n')}
Quizzes across the whole scope: ${scopeQuizzes.length ? scopeQuizzes.map((q) => `${q.right}/${q.answered}`).join(', ') : 'none yet'}${scopeMissed.length ? `; recently missed: ${scopeMissed.map((x) => `"${x}"`).join(' ')}` : ''}

Make me a practical study plan for today: which lectures and topics to focus on, in what order, and roughly how long each, prioritising what I haven't studied yet and what my quiz results show I'm weak on. Then give a short day-by-day outline for the remaining days until the exam (keep the last day for light review). Keep it concise and realistic. Your plan and advice go in <add> tags; when you describe what a lecture covers, use <lec> tags.`;
  const display = days > 0 ? `Today's study plan (${days} day${days === 1 ? '' : 's'} until ${name})` : `Today's study plan (${name} is today)`;
  return { question, display };
}

if (process.env.MARGIN_TEST) global.marginTest = { showQuick, checkForNewLectures };

function setCurrentSlide(contextId, n, auto) {
  currentSlide = n ? { contextId, n, auto } : null;
  sendAll('slide:changed', { contextId, n: n || null, auto: !!auto });
  return currentSlide;
}

function marginWindowRects() {
  if (process.env.MARGIN_TEST_NOMASK) return [];
  return BrowserWindow.getAllWindows().filter((w) => w.isVisible() && !w.isMinimized()).map((w) => w.getBounds());
}

// Slide text of every lecture in a course, as one index, so the screen can be matched to any of them.
// Rebuilt only when a lecture's PDF changes.
const courseIndexes = new Map(); // course path -> { key, value: Promise }
function courseIndex(course) {
  const lectures = course.lectures.filter((l) => l.slidesPath);
  const key = lectures.map((l) => { try { return l.slidesPath + ':' + fs.statSync(l.slidesPath).mtimeMs; } catch { return l.slidesPath; } }).join('|');
  const hit = courseIndexes.get(course.path);
  if (hit && hit.key === key) return hit.value;
  const value = (async () => {
    const pages = [];
    const slides = [];
    for (const l of lectures) {
      let ps = [];
      try { ps = (await extractSlides(l.slidesPath, store.cacheDir)).pages || []; } catch { continue; }
      ps.forEach((p, i) => { pages.push(p); slides.push({ lectureId: l.id, n: i + 1 }); });
    }
    return { index: buildIndex(pages), slides };
  })();
  value.catch(() => courseIndexes.delete(course.path));
  courseIndexes.set(course.path, { key, value });
  return value;
}

// ---------- Updates ----------
// Personal edition: pulls new versions into the project folder it runs from (used from the next launch).
// Public download: says when a newer release is on GitHub. Checks at launch and every 6 hours.
let updateReady = null;
async function checkForUpdates() {
  setTimeout(checkForUpdates, 6 * 60 * 60 * 1000);
  if (process.env.MARGIN_TEST || process.env.MARGIN_DEMO) return;
  const told = store.readSettings().updateNotified;
  const notify = (version, title, body, onClick) => {
    if (told === version || !Notification.isSupported()) return;
    store.saveSettings({ updateNotified: version });
    const n = new Notification({ title, body, silent: true });
    n.on('click', onClick);
    n.show();
  };
  if (store.edition === 'public') {
    const r = await updater.newerRelease(app.getVersion(), (url, o) => require('electron').net.fetch(url, o));
    if (r) notify(r.version, `Margin ${r.version} is available`, 'Click to download it from GitHub.', () => shell.openExternal(r.url));
    return;
  }
  const r = await updater.updateProjectFolder(__dirname);
  if (r?.updated) {
    updateReady = r.updated;
    if (win && !win.isDestroyed()) win.webContents.send('update:ready', { version: r.updated });
    notify(r.updated, `Margin updated to ${r.updated}`, 'It switches over next time Margin opens. Click to restart now.', restartForUpdate);
  } else if (r?.blocked) {
    console.log('[margin] not updating, files changed here:', r.blocked.join(', '));
  }
}
function restartForUpdate() { app.relaunch(); app.exit(0); }

// Screenshots go to Claude as JPEGs, scaled down to what Claude actually uses (smaller = fewer tokens)
function imageForClaude(img) {
  if (!img || img.isEmpty()) return null;
  const maxSide = store.edition === 'public' ? 1092 : 1568;
  const { width, height } = img.getSize();
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const full = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img;
  const thumbScale = Math.min(1, 360 / Math.max(width, height));
  const thumb = img.resize({ width: Math.max(1, Math.round(width * thumbScale)), height: Math.max(1, Math.round(height * thumbScale)), quality: 'good' });
  return {
    mediaType: 'image/jpeg',
    data: full.toJPEG(85).toString('base64'),
    thumb: 'data:image/jpeg;base64,' + thumb.toJPEG(75).toString('base64'),
  };
}
