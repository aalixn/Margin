import { StreamRenderer, toPlain, toHtml } from './render.js';
import { SlideDeck } from './slides.js';

const api = window.margin;
const $ = (s) => document.querySelector(s);

const state = {
  settings: null,
  library: null,
  ctxId: null,        // a lecture's file path, or "scope:<course folder>"
  ctx: null,          // { id, kind, course, lectures: [...], history }
  history: [],
  activeRequest: null,
  deepProgress: {},   // lectureId -> 0..1 while a full read is running
  attachments: [],    // images to send with the next question: { mediaType, data, thumb }
  slide: null,        // the slide you're looking at in the current lecture (1-based), or null
  slidesOpen: localStorage.getItem('slidesOpen') !== '0',
  collapsed: new Set(JSON.parse(localStorage.getItem('collapsed') || '[]')),
  showHidden: new Set(), // courses where hidden lectures are temporarily shown
};

const FONTS = [
  { id: 'newyork', name: 'New York', css: 'ui-serif, "New York", Georgia, serif' },
  { id: 'sf', name: 'San Francisco', css: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif' },
  { id: 'rounded', name: 'SF Rounded', css: 'ui-rounded, "SF Pro Rounded", -apple-system, sans-serif' },
  { id: 'charter', name: 'Charter', css: 'Charter, Georgia, serif' },
  { id: 'iowan', name: 'Iowan', css: '"Iowan Old Style", Palatino, Georgia, serif' },
  { id: 'avenir', name: 'Avenir Next', css: '"Avenir Next", Avenir, sans-serif' },
];

const LECTURE_SUGGESTIONS = [
  'Give me the big picture of this lecture',
  'What should I already know before this lecture?',
  'Explain the hardest concept here simply',
  'What would likely be tested from this?',
];
const SCOPE_SUGGESTIONS = [
  'What are the main themes across these lectures?',
  'How do these lectures connect to each other?',
  'Make me a study plan for these lectures',
  'What are the easiest things to mix up here?',
];
const QUIZ_COUNT = { lecture: 5, scope: 8 };
const LETTERS = 'ABCDEFGH';

const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const isScope = () => state.ctx?.kind === 'scope';

// ---------- Exam dates ----------
function coursePathOf(scopeId) { return scopeId.replace(/^scope:/, ''); }
function examFor(coursePath) { return (state.settings.exams || {})[coursePath] || null; }
function daysUntil(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - today) / 86400000);
}
function daysLabel(days) {
  if (days < 0) return 'passed';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `${days} days`;
}
function formatExamDate(dateStr) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------
function splitCourse(name) {
  const i = name.lastIndexOf(' - ');
  return i > 0 ? { title: name.slice(0, i), code: name.slice(i + 3) } : { title: name, code: '' };
}

function renderSidebar() {
  const nav = $('#courses');
  const filter = $('#filter').value.trim().toLowerCase();
  nav.innerHTML = '';
  if (!state.library?.courses?.length) {
    nav.innerHTML = `<div class="warn" style="margin:12px">No courses found. Choose your courses folder in Settings.</div>`;
    return;
  }
  const hiddenSet = new Set(state.settings.hiddenLectures || []);
  for (const course of state.library.courses) {
    const { title, code } = splitCourse(course.name);
    const match = (l) => !filter || `${l.number ?? ''} ${l.title}`.toLowerCase().includes(filter) || course.name.toLowerCase().includes(filter);
    const reveal = state.showHidden.has(course.name);
    const hiddenCount = [...course.lectures, ...course.other].filter((l) => hiddenSet.has(l.id)).length;
    const visible = (l) => reveal || !hiddenSet.has(l.id);
    const lectures = course.lectures.filter(match).filter(visible);
    const other = course.other.filter(match).filter(visible);
    if (!lectures.length && !other.length) continue;
    const inScope = course.lectures.filter((l) => !hiddenSet.has(l.id)).length;

    const wrap = document.createElement('div');
    wrap.className = 'course' + (state.collapsed.has(course.name) && !filter ? ' collapsed' : '');
    const head = document.createElement('button');
    head.className = 'course-head';
    head.innerHTML = `<span class="course-name"></span><span class="course-code"></span><span class="chev">▾</span>`;
    head.querySelector('.course-name').textContent = title;
    head.querySelector('.course-code').textContent = code;
    head.onclick = () => {
      state.collapsed.has(course.name) ? state.collapsed.delete(course.name) : state.collapsed.add(course.name);
      localStorage.setItem('collapsed', JSON.stringify([...state.collapsed]));
      wrap.classList.toggle('collapsed');
    };
    wrap.appendChild(head);

    const ul = document.createElement('ul');
    ul.className = 'lecture-list';

    if (!filter && inScope > 1) {
      const li = document.createElement('li');
      li.className = 'lecture scope-item' + (course.scopeId === state.ctxId ? ' active' : '');
      li.dataset.id = course.scopeId;
      li.innerHTML = `<span class="num"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M5 6h6M5 9h4"/></svg></span><span class="t">Exam scope</span><span class="scope-count"></span>${course.scopeHasChat ? '<span class="has-chat"></span>' : ''}`;
      const exam = examFor(course.path);
      const days = exam?.date ? daysUntil(exam.date) : null;
      li.querySelector('.scope-count').textContent = days != null && days >= 0 ? daysLabel(days) : `${inScope} lectures`;
      if (days != null && days >= 0 && days <= 7) li.querySelector('.scope-count').classList.add('soon');
      li.title = 'Ask across every lecture that isn’t hidden';
      li.onclick = () => openContext(course.scopeId);
      ul.appendChild(li);
    }

    const addItem = (l) => {
      const li = document.createElement('li');
      li.className = 'lecture' + (l.id === state.ctxId ? ' active' : '') + (hiddenSet.has(l.id) ? ' is-hidden' : '');
      li.dataset.id = l.id;
      li.innerHTML = `<span class="num"></span><span class="t"></span>${l.hasChat ? '<span class="has-chat" title="Has a conversation"></span>' : ''}`;
      li.querySelector('.num').textContent = l.number ?? '·';
      li.querySelector('.t').textContent = l.title;
      li.onclick = () => openContext(l.id);
      li.oncontextmenu = (e) => { e.preventDefault(); showLectureMenu(e, course, l); };
      ul.appendChild(li);
    };
    lectures.forEach(addItem);
    if (other.length) {
      const lab = document.createElement('li');
      lab.className = 'other-label';
      lab.textContent = 'Other PDFs';
      ul.appendChild(lab);
      other.forEach(addItem);
    }
    if (hiddenCount) {
      const t = document.createElement('button');
      t.className = 'hidden-toggle';
      t.textContent = reveal ? `Hide ${hiddenCount} hidden` : `${hiddenCount} hidden · show`;
      t.onclick = () => { reveal ? state.showHidden.delete(course.name) : state.showHidden.add(course.name); renderSidebar(); };
      ul.appendChild(t);
    }
    wrap.appendChild(ul);
    nav.appendChild(wrap);
  }
}

// ---------- Hiding lectures (e.g. content not on the next exam) ----------
async function setHidden(ids, hide) {
  const set = new Set(state.settings.hiddenLectures || []);
  ids.forEach((id) => (hide ? set.add(id) : set.delete(id)));
  state.settings = { ...state.settings, ...(await api.saveSettings({ hiddenLectures: [...set] })) };
  renderSidebar();
  if (isScope()) openContext(state.ctxId); // the scope just changed
}

function showLectureMenu(e, course, lecture) {
  const menu = $('#ctx-menu');
  const hidden = new Set(state.settings.hiddenLectures || []);
  const all = [...course.lectures, ...course.other];
  const items = [];
  items.push(hidden.has(lecture.id) ? ['Unhide this lecture', () => setHidden([lecture.id], false)] : ['Hide this lecture', () => setHidden([lecture.id], true)]);
  if (lecture.number != null) {
    const before = course.lectures.filter((l) => l.number < lecture.number).map((l) => l.id);
    if (before.length) items.push([`Hide everything before lecture ${lecture.number}`, () => setHidden(before, true)]);
  }
  if (all.some((l) => hidden.has(l.id))) items.push(['Unhide all in this course', () => setHidden(all.map((l) => l.id), false)]);
  menu.innerHTML = '';
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { menu.classList.add('hidden'); fn(); };
    menu.appendChild(b);
  }
  menu.classList.remove('hidden');
  menu.style.left = Math.min(e.clientX, window.innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - menu.offsetHeight - 8) + 'px';
}
document.addEventListener('click', () => $('#ctx-menu').classList.add('hidden'));
window.addEventListener('blur', () => $('#ctx-menu').classList.add('hidden'));

async function refreshLibrary() {
  state.library = await api.scanLibrary();
  renderSidebar();
}

// ---------------------------------------------------------------------------
// Opening a lecture or exam scope
// ---------------------------------------------------------------------------
function setComposerEnabled(on) {
  $('#question').disabled = !on;
  $('#question').placeholder = isScope() ? 'Ask across these lectures…' : 'Ask about this lecture…';
  $('#quiz-btn').disabled = !on;
  $('#shot-btn').disabled = !on;
  $('#mic-btn').disabled = !on;
  updateSendState();
}

function updateSendState() {
  const busy = !!state.activeRequest;
  $('#send').classList.toggle('hidden', busy);
  $('#stop').classList.toggle('hidden', !busy);
  $('#send').disabled = busy || !state.ctxId || !$('#question').value.trim();
  $('#quiz-btn').disabled = busy || !state.ctxId;
}

async function openContext(id) {
  if (state.activeRequest) await stop();
  let data;
  try {
    data = await api.openContext(id);
  } catch (e) {
    showNotice(cleanErr(e));
    return;
  }
  hideNotice();
  state.ctxId = id;
  state.ctx = data;
  state.history = data.history;
  document.querySelectorAll('.lecture').forEach((el) => el.classList.toggle('active', el.dataset.id === id));
  const { title, code } = splitCourse(data.course);
  $('#crumb').textContent = [title, code].filter(Boolean).join(' · ');
  if (isScope()) {
    const exam = examFor(coursePathOf(id));
    const days = exam?.date ? daysUntil(exam.date) : null;
    $('#lecture-title').textContent = `Exam scope · ${data.lectures.length} lectures` + (days != null && days >= 0 ? ` · ${exam.name || 'Exam'} ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}` : '');
  } else {
    const l = data.lectures[0];
    $('#lecture-title').textContent = (l.number != null ? `${l.number}. ` : '') + l.title;
  }
  $('#topbar').classList.add('has-context');
  state.attachments = [];
  const cur = await api.getSlide();
  state.slide = cur && cur.contextId === id ? cur.n : null;
  state.cardNote = await api.cardNote(id).catch(() => null);
  renderThread();
  renderDeepUI();
  setupSlides();
  renderAttachments();
  setComposerEnabled(true);
  $('#question').focus();
}

// ---------------------------------------------------------------------------
// Full reads (figures + handwriting)
// ---------------------------------------------------------------------------
function deepCounts() {
  const ls = state.ctx?.lectures || [];
  const done = ls.filter((l) => l.deep === 'done').length;
  const running = ls.filter((l) => l.deep === 'running' || l.deep === 'queued').length;
  return { total: ls.length, done, running, left: ls.filter((l) => l.deep === 'none' || l.deep === 'error').length };
}

function startDeepRead(ids) {
  for (const l of state.ctx.lectures) if (ids.includes(l.id)) l.deep = 'queued';
  api.deepRead(ids);
  renderDeepUI();
}

function deepIdsToRead() {
  return state.ctx.lectures.filter((l) => l.deep === 'none' || l.deep === 'error').map((l) => l.id);
}

function renderDeepUI() {
  const pill = $('#deep-pill');
  if (!state.ctx) { pill.classList.add('hidden'); return; }
  pill.classList.remove('hidden');
  const { total, done, running, left } = deepCounts();
  pill.className = 'deep-pill';
  if (!isScope()) {
    const l = state.ctx.lectures[0];
    const p = state.deepProgress[l.id];
    if (l.deep === 'done') { pill.textContent = 'Fully read'; pill.classList.add('done'); pill.title = 'Claude has read the text, figures and your handwriting. Click to read it again.'; }
    else if (l.deep === 'running' || l.deep === 'queued') { pill.textContent = p != null ? `Reading… ${Math.round(p * 100)}%` : 'Starting read…'; pill.classList.add('busy'); pill.title = 'Claude is reading the figures and your handwriting'; }
    else { pill.textContent = 'Text only · Read figures'; pill.classList.add('todo'); pill.title = 'Let Claude read the figures, diagrams and your handwriting (once, about a minute)'; }
  } else {
    if (running) { pill.textContent = `Reading… ${done}/${total}`; pill.classList.add('busy'); }
    else if (!left) { pill.textContent = `All ${total} fully read`; pill.classList.add('done'); }
    else { pill.textContent = `${done}/${total} fully read · Read the rest`; pill.classList.add('todo'); }
    pill.title = 'Full reads include figures and your handwriting';
  }

  // The intro card (only shown before the first question)
  const card = document.querySelector('[data-deep-card]');
  if (card) renderDeepCard(card);
  document.querySelectorAll('[data-deep-dot]').forEach((dot) => {
    const l = state.ctx.lectures.find((x) => x.id === dot.dataset.deepDot);
    dot.className = 'deep-dot ' + (l?.deep || 'none');
  });
}

function renderDeepCard(card) {
  const { total, done, running, left } = deepCounts();
  card.innerHTML = '';
  const text = document.createElement('div');
  text.className = 'read-text';
  const btn = document.createElement('button');
  btn.className = 'btn';
  const bar = document.createElement('div');
  bar.className = 'progress';
  bar.innerHTML = '<i></i>';

  if (!isScope()) {
    const l = state.ctx.lectures[0];
    const p = state.deepProgress[l.id];
    if (l.deep === 'done') {
      card.classList.add('done');
      text.innerHTML = '<strong>Fully read.</strong> Claude has the text, a description of every figure, and your handwriting from these slides.';
      card.append(text);
      return;
    }
    card.classList.remove('done');
    if (l.deep === 'running' || l.deep === 'queued') {
      text.innerHTML = `<strong>Reading the figures${l.annotated ? ' and your handwriting' : ''}…</strong> You can keep asking questions while this runs.`;
      bar.firstChild.style.width = `${Math.round((p || 0.02) * 100)}%`;
      card.append(text, bar);
      return;
    }
    text.innerHTML = l.lowText
      ? '<strong>These slides are mostly pictures,</strong> so Margin can only see a little of them. Let Claude read the figures' + (l.annotated ? ' and your handwriting' : '') + ' once (about a minute).'
      : '<strong>Text only so far.</strong> Let Claude read the figures and diagrams' + (l.annotated ? ', plus your handwriting from the annotated copy,' : '') + ' once (about a minute).';
    if (state.settings.provider === 'apikey') text.innerHTML += ` <span class="cost">This sends the whole PDF (${l.slideCount ?? 'all'} pages) to Claude once, which uses more tokens than a normal question.</span>`;
    btn.textContent = 'Read figures & notes';
    btn.onclick = () => startDeepRead([l.id]);
    card.append(text, btn);
    return;
  }

  if (!left && !running) {
    card.classList.add('done');
    text.innerHTML = `<strong>All ${total} lectures fully read,</strong> including figures and your handwriting.`;
    card.append(text);
    return;
  }
  card.classList.remove('done');
  if (running) {
    text.innerHTML = `<strong>Reading lectures… ${done} of ${total} done.</strong> You can ask questions while this runs.`;
    bar.firstChild.style.width = `${Math.round((done / total) * 100)}%`;
    card.append(text, bar);
    return;
  }
  text.innerHTML = `<strong>${done} of ${total} lectures fully read.</strong> The rest are text only. Reading them lets Claude see the figures and your handwriting (about a minute each).`;
  btn.textContent = `Read the other ${left}`;
  btn.onclick = () => startDeepRead(deepIdsToRead());
  card.append(text, btn);
}

api.onDeepUpdate(({ lectureId, status, progress, message }) => {
  if (status === 'running') state.deepProgress[lectureId] = progress ?? state.deepProgress[lectureId];
  else delete state.deepProgress[lectureId];
  const l = state.ctx?.lectures.find((x) => x.id === lectureId);
  if (l) {
    l.deep = status === 'error' ? 'error' : status;
    if (status === 'error' && message) showNotice(`Couldn't fully read "${l.title}": ${message}`);
  }
  renderDeepUI();
});

$('#deep-pill').addEventListener('click', () => {
  if (!state.ctx) return;
  if (!isScope()) {
    const l = state.ctx.lectures[0];
    if (l.deep === 'running' || l.deep === 'queued') return;
    if (l.deep === 'done' && !confirm('Read these slides again? Do this if you added new handwriting.')) return;
    startDeepRead([l.id]);
  } else {
    const ids = deepIdsToRead();
    if (ids.length) startDeepRead(ids);
  }
});

// ---------------------------------------------------------------------------
// Thread
// ---------------------------------------------------------------------------
function freshThread() {
  const thread = $('#thread');
  thread.innerHTML = '<div class="thread-inner"></div>';
  return thread.firstChild;
}

function chip(label, fn, cls = '') {
  const b = document.createElement('button');
  b.className = 'chip ' + cls;
  b.textContent = label;
  b.onclick = fn;
  return b;
}

function renderIntro(inner) {
  const intro = document.createElement('div');
  intro.className = 'intro';
  const h = document.createElement('h2');
  const meta = document.createElement('div');
  meta.className = 'meta';
  if (isScope()) {
    h.textContent = 'Exam scope';
    meta.textContent = 'Every lecture in this course that isn’t hidden. Right-click lectures in the sidebar to change it.';
  } else {
    const l = state.ctx.lectures[0];
    h.textContent = l.title;
    meta.textContent = `${l.slideCount ?? '?'} slides${l.annotated ? ' · annotated copy found' : ''}`;
  }
  intro.append(h, meta);

  if (isScope()) intro.appendChild(renderExamCard());

  if (isScope()) {
    const list = document.createElement('div');
    list.className = 'scope-list';
    for (const l of state.ctx.lectures) {
      const row = document.createElement('button');
      row.className = 'scope-row';
      row.innerHTML = `<span class="n"></span><span class="t"></span><span class="deep-dot" data-deep-dot=""></span>`;
      row.querySelector('.n').textContent = l.number ?? '·';
      row.querySelector('.t').textContent = l.title;
      row.querySelector('.deep-dot').dataset.deepDot = l.id;
      row.title = 'Open this lecture';
      row.onclick = () => openContext(l.id);
      list.appendChild(row);
    }
    intro.appendChild(list);
  }

  const card = document.createElement('div');
  card.className = 'read-card';
  card.dataset.deepCard = '';
  intro.appendChild(card);

  const chips = document.createElement('div');
  chips.className = 'chips';
  chips.appendChild(chip(`Quiz me · ${QUIZ_COUNT[state.ctx.kind]} questions`, () => startQuiz(), 'chip-quiz'));
  for (const s of isScope() ? SCOPE_SUGGESTIONS : LECTURE_SUGGESTIONS) chips.appendChild(chip(s, () => askQuestion(s)));
  intro.appendChild(chips);
  inner.appendChild(intro);
}

function renderExamCard() {
  const coursePath = coursePathOf(state.ctxId);
  const exam = examFor(coursePath);
  const card = document.createElement('div');
  card.className = 'exam-card';

  const showForm = () => {
    card.innerHTML = '';
    card.classList.add('editing');
    const name = document.createElement('input');
    name.type = 'text'; name.placeholder = 'Final exam'; name.value = exam?.name || '';
    const date = document.createElement('input');
    date.type = 'date'; date.value = exam?.date || '';
    const save = document.createElement('button'); save.className = 'btn primary'; save.textContent = 'Save';
    const cancel = document.createElement('button'); cancel.className = 'btn'; cancel.textContent = 'Cancel';
    save.onclick = async () => {
      if (!date.value) { date.focus(); return; }
      const exams = { ...(state.settings.exams || {}), [coursePath]: { name: name.value.trim() || 'Final exam', date: date.value } };
      state.settings = { ...state.settings, ...(await api.saveSettings({ exams })) };
      renderSidebar();
      openContext(state.ctxId);
    };
    cancel.onclick = () => { const c = renderExamCard(); if (card.classList.contains('pinned')) c.classList.add('pinned'); card.replaceWith(c); };
    const row = document.createElement('div'); row.className = 'exam-form';
    row.append(name, date, save, cancel);
    if (exam) {
      const remove = document.createElement('button'); remove.className = 'btn ghost'; remove.textContent = 'Remove date';
      remove.onclick = async () => {
        const exams = { ...(state.settings.exams || {}) }; delete exams[coursePath];
        state.settings = { ...state.settings, ...(await api.saveSettings({ exams })) };
        renderSidebar(); openContext(state.ctxId);
      };
      row.appendChild(remove);
    }
    card.appendChild(row);
    name.focus();
  };

  if (!exam?.date) {
    card.innerHTML = '<div class="exam-text"><strong>No exam date yet.</strong> Add one to get a countdown and a study plan for each day.</div>';
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Set exam date';
    b.onclick = showForm;
    card.appendChild(b);
    return card;
  }
  const days = daysUntil(exam.date);
  card.classList.add(days >= 0 && days <= 7 ? 'soon' : 'set');
  const big = document.createElement('div');
  big.className = 'exam-days';
  big.innerHTML = days < 0 ? '<span>Done</span>' : `<span>${days}</span><small>${days === 1 ? 'day' : 'days'}</small>`;
  if (days === 0) big.innerHTML = '<span>Today</span>';
  const txt = document.createElement('div');
  txt.className = 'exam-text';
  txt.innerHTML = '<strong></strong><span></span>';
  txt.querySelector('strong').textContent = exam.name || 'Exam';
  txt.querySelector('span').textContent = ` · ${formatExamDate(exam.date)}`;
  const plan = document.createElement('button');
  plan.className = 'btn primary';
  plan.textContent = 'Today’s study plan';
  plan.disabled = days < 0;
  plan.onclick = () => askQuestion(days > 0 ? `Today's study plan (${days} day${days === 1 ? '' : 's'} until ${exam.name || 'the exam'})` : `Today's study plan (${exam.name || 'exam'} is today)`, 'plan');
  const edit = document.createElement('button');
  edit.className = 'btn ghost';
  edit.textContent = 'Edit';
  edit.onclick = showForm;
  card.append(big, txt, plan, edit);
  return card;
}

function renderThread() {
  const inner = freshThread();
  if (!state.history.length) {
    renderIntro(inner);
    renderDeepUI();
    return;
  }
  if (isScope()) {
    const bar = renderExamCard();
    bar.classList.add('pinned');
    inner.appendChild(bar);
  }
  let turn = null;
  state.history.forEach((m, i) => {
    if (m.role === 'user') {
      turn = addTurn(m.content, m.kind === 'quiz-request', { images: m.images, slide: m.slide });
    } else if (turn) {
      if (m.kind === 'quiz') renderQuiz(turn.answer, m, i);
      else {
        new StreamRenderer(turn.answer).setFull(m.content);
        addTurnActions(turn, m.content, turn.question, m.model, i, m.tokens);
      }
    }
  });
  requestAnimationFrame(() => { $('#thread').scrollTop = $('#thread').scrollHeight; });
}

function addTurn(question, isQuiz = false, extras = {}) {
  let inner = $('#thread .thread-inner');
  if (!inner || inner.querySelector('.intro')) {
    inner = freshThread();
    if (isScope()) { const bar = renderExamCard(); bar.classList.add('pinned'); inner.appendChild(bar); }
  }
  const turn = document.createElement('div');
  turn.className = 'turn';
  const q = document.createElement('div');
  q.className = 'q' + (isQuiz ? ' q-quiz' : '');
  q.textContent = question;
  if (extras.slide) {
    const s = document.createElement('span');
    s.className = 'q-slide';
    s.textContent = `· slide ${extras.slide}`;
    q.appendChild(s);
  }
  const answer = document.createElement('div');
  answer.className = 'a';
  turn.append(q);
  if (extras.images?.length) {
    const row = document.createElement('div');
    row.className = 'q-images';
    for (const src of extras.images) {
      const img = document.createElement('img');
      img.src = src;
      img.onclick = () => openImage(src);
      row.appendChild(img);
    }
    turn.append(row);
  }
  turn.append(answer);
  inner.appendChild(turn);
  return { el: turn, answer, question };
}

const FOLLOW_UPS = [
  ['Simpler', 'Explain that again more simply, as if I’m new to this topic.'],
  ['Go deeper', 'Go deeper on that: more detail on the mechanism, and how it connects to the rest of the lecture.'],
  ['Example', 'Give me a concrete example of that.'],
];

const MODEL_NAMES = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' };
const NEXT_MODEL = { haiku: 'sonnet', sonnet: 'opus' };

function addTurnActions(turn, text, question, model, index, tokens) {
  const bar = document.createElement('div');
  bar.className = 'turn-actions';
  const next = NEXT_MODEL[model];
  if (next && Number.isInteger(index)) {
    const more = document.createElement('button');
    more.className = 'follow more-btn';
    more.innerHTML = '<span>More detail</span><span class="more-model"></span>';
    more.querySelector('.more-model').textContent = MODEL_NAMES[next];
    more.title = `Answer this again with ${MODEL_NAMES[next]}`;
    more.onclick = () => askQuestion(question, undefined, { model: next, replace: { turn, index } });
    bar.appendChild(more);
  }
  for (const [label, prompt] of FOLLOW_UPS) {
    const b = document.createElement('button');
    b.className = 'follow';
    b.textContent = label;
    b.onclick = () => askQuestion(prompt);
    bar.appendChild(b);
  }
  const qz = document.createElement('button');
  qz.className = 'follow follow-quiz';
  qz.textContent = 'Quiz me on this';
  qz.onclick = () => startQuiz({ count: 3, focus: `only what you explained in your answer to my question "${(question || '').slice(0, 300)}"` });
  bar.appendChild(qz);
  if (state.cardNote && !isScope()) {
    const cb = document.createElement('button');
    cb.className = 'follow follow-cards';
    cb.textContent = '+ Cards';
    cb.title = `Make cards from this answer and add them to “${state.cardNote.name}” in Anki Papers`;
    cb.onclick = () => openCardsPanel(turn, question, text);
    bar.appendChild(cb);
  }
  const sep = document.createElement('span');
  sep.className = 'sep';
  bar.appendChild(sep);
  const copy = document.createElement('button');
  copy.textContent = 'Copy';
  copy.onclick = async () => {
    await navigator.clipboard.writeText(toPlain(text));
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy'), 1200);
  };
  bar.appendChild(copy);
  if (model && MODEL_NAMES[model]) {
    const tag = document.createElement('span');
    tag.className = 'model-tag';
    tag.textContent = MODEL_NAMES[model];
    tag.title = `Answered by ${MODEL_NAMES[model]}` + (tokens ? ` · ${fmtTokens(tokens)} tokens` : '');
    bar.appendChild(tag);
  }
  turn.el.appendChild(bar);
}

// ---------------------------------------------------------------------------
// AnkiPapers cards from an answer (personal edition)
// ---------------------------------------------------------------------------
function openCardsPanel(turn, question, answer) {
  if (turn.el.querySelector('.cards-panel')) return;
  const contextId = state.ctxId;
  const panel = document.createElement('div');
  panel.className = 'cards-panel';
  panel.innerHTML = `
    <div class="cp-head"><span class="cp-title">Cards for <b></b></span><span class="cp-status"><span class="thinking"><i></i><i></i><i></i></span> Writing cards…</span></div>
    <textarea class="cp-text" spellcheck="false" hidden></textarea>
    <div class="cp-row" hidden><label>Section <select class="cp-section"></select></label><span class="cp-count"></span><span class="sep"></span>
      <button class="cp-cancel">Cancel</button><button class="cp-add primary">Add to note</button></div>`;
  panel.querySelector('.cp-title b').textContent = state.cardNote?.name || 'this lecture';
  turn.el.appendChild(panel);
  requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  const ta = panel.querySelector('.cp-text');
  const status = panel.querySelector('.cp-status');
  const count = () => ta.value.split('\n').filter((l) => /(>>|<>|\{\{)/.test(l) && !/^\s*&&/.test(l)).length;
  const showCount = () => { const n = count(); panel.querySelector('.cp-count').textContent = n === 1 ? '1 card' : `${n} cards`; panel.querySelector('.cp-add').disabled = !n; };
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 360) + 'px'; };
  ta.addEventListener('input', () => { showCount(); grow(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); const p = ta.selectionStart; ta.setRangeText('    ', p, ta.selectionEnd, 'end'); showCount(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); panel.querySelector('.cp-add').click(); }
    if (e.key === 'Escape') panel.querySelector('.cp-cancel').click();
  });
  const requestId = crypto.randomUUID();
  let done = false;
  panel.querySelector('.cp-cancel').onclick = () => { if (!done) api.stop(requestId); done = true; panel.remove(); };
  api.suggestCards({ requestId, contextId, question, answer }).then((r) => {
    if (done) return;
    if (!r.count) { status.textContent = 'Nothing new to add: those facts are already in your cards.'; panel.querySelector('.cp-row').hidden = false; panel.querySelector('.cp-add').hidden = true; panel.querySelector('label').hidden = true; return; }
    status.textContent = 'Edit them if you like, then add them to the note.';
    const sel = panel.querySelector('.cp-section');
    for (const name of r.sections) sel.add(new Option(name, name));
    sel.add(new Option('New section: “Added from Margin”', ''));
    sel.value = r.section || '';
    ta.value = r.cards;
    ta.hidden = false;
    panel.querySelector('.cp-row').hidden = false;
    showCount(); grow(); ta.focus();
  }).catch((e) => {
    if (done) return;
    status.textContent = cleanErr(e);
    status.classList.add('error-text');
    panel.querySelector('.cp-row').hidden = false;
    panel.querySelector('.cp-add').hidden = true;
    panel.querySelector('label').hidden = true;
  });
  panel.querySelector('.cp-add').onclick = async () => {
    const btn = panel.querySelector('.cp-add');
    btn.disabled = true;
    try {
      const r = await api.addCards({ contextId, section: panel.querySelector('.cp-section').value, cards: ta.value });
      done = true;
      state.cardNote = { ...state.cardNote, count: (state.cardNote?.count || 0) + r.added };
      panel.classList.add('added');
      const n = r.added === 1 ? '1 card' : `${r.added} cards`;
      panel.innerHTML = '<span class="cp-done"></span>';
      panel.querySelector('.cp-done').textContent = r.queued
        ? `Queued ${n} for “${r.note}”. They'll be added next time Anki is open.`
        : `✓ Added ${n} to “${r.note}” · ${r.section}. Press Ctrl+G in Anki Papers to make them.`;
    } catch (e) {
      btn.disabled = false;
      status.textContent = cleanErr(e);
      status.classList.add('error-text');
    }
  };
}

function markHasChat(id) {
  for (const c of state.library?.courses || []) {
    if (c.scopeId === id) c.scopeHasChat = true;
    for (const l of [...c.lectures, ...c.other]) if (l.id === id) l.hasChat = true;
  }
  renderSidebar();
}

// replace: { turn, index } re-answers an earlier question in place (used by "More detail")
async function askQuestion(question, kind, { model, replace } = {}) {
  question = question.trim();
  if (!question || !state.ctxId || state.activeRequest) return;
  hideNotice();
  if (!replace) { $('#question').value = ''; autoGrow(); }

  const images = replace ? [] : state.attachments.slice();
  const slideAtAsk = state.slide;
  if (!replace) { state.attachments = []; renderAttachments(); }
  const turn = replace ? replace.turn : addTurn(question, false, { images: images.map((i) => i.thumb), slide: slideAtAsk });
  if (replace) turn.el.querySelector('.turn-actions')?.remove();
  turn.answer.innerHTML = '<div class="thinking"><i></i><i></i><i></i></div>';
  // Bring the new question into view once; after that the answer grows below it and the
  // scroll position is left entirely to the user.
  if (!replace) requestAnimationFrame(() => turn.el.scrollIntoView({ block: 'start', behavior: 'smooth' }));

  const requestId = crypto.randomUUID();
  const renderer = new StreamRenderer(turn.answer);
  let started = false;
  let text = '';
  const contextId = state.ctxId;

  state.activeRequest = {
    id: requestId,
    onDelta: (chunk) => {
      if (!started) { started = true; turn.answer.innerHTML = ''; }
      text += chunk;
      renderer.push(chunk);
    },
    onDone: (model, tokens) => {
      if (!started) turn.answer.innerHTML = '';
      if (text) {
        let index;
        if (state.ctxId === contextId) {
          if (replace) { state.history[replace.index] = { role: 'assistant', content: text, model }; index = replace.index; }
          else { state.history.push({ role: 'user', content: question, images: images.map((i) => i.thumb), slide: slideAtAsk }, { role: 'assistant', content: text, model }); index = state.history.length - 1; }
        }
        addTurnActions(turn, text, question, model, index, tokens);
        markHasChat(contextId);
      }
    },
    onError: (message) => {
      const err = document.createElement('div');
      err.className = 'error';
      err.textContent = message;
      if (!started) turn.answer.innerHTML = '';
      turn.answer.appendChild(err);
    },
  };
  updateSendState();

  try {
    await api.ask({ requestId, contextId, question, kind, model, replaceIndex: replace?.index, images: images.map(({ mediaType, data, thumb }) => ({ mediaType, data, thumb })) });
  } catch (e) {
    state.activeRequest?.onError(cleanErr(e));
    finish(requestId);
  }
}

function finish(requestId) {
  if (state.activeRequest?.id === requestId) state.activeRequest = null;
  updateSendState();
}

async function stop() {
  if (state.activeRequest) await api.stop(state.activeRequest.id);
}

api.onDelta(({ requestId, text }) => { if (state.activeRequest?.id === requestId) state.activeRequest.onDelta(text); });
api.onDone(({ requestId, model, tokens }) => { if (state.activeRequest?.id === requestId) { state.activeRequest.onDone(model, tokens); finish(requestId); } });
api.onError(({ requestId, message }) => { if (state.activeRequest?.id === requestId) { state.activeRequest.onError(message); finish(requestId); } });

// ---------------------------------------------------------------------------
// Quiz
// ---------------------------------------------------------------------------
async function startQuiz({ count, focus } = {}) {
  if (!state.ctxId || state.activeRequest) return;
  hideNotice();
  count = count || QUIZ_COUNT[state.ctx.kind];
  const label = focus ? `Quiz me on this (${count} questions)` : `Quiz me (${count} questions)`;
  const turn = addTurn(label, true);
  turn.answer.innerHTML = '<div class="quiz-loading"><div class="thinking"><i></i><i></i><i></i></div><span>Writing your quiz…</span></div>';
  $('#thread').scrollTop = $('#thread').scrollHeight;

  const requestId = crypto.randomUUID();
  const contextId = state.ctxId;
  state.activeRequest = { id: requestId, onDelta() {}, onDone() {}, onError() {} };
  updateSendState();
  try {
    const { quiz, index } = await api.quiz({ requestId, contextId, count, focus });
    const entry = { role: 'assistant', kind: 'quiz', quiz, answers: [] };
    if (state.ctxId === contextId) {
      state.history.push({ role: 'user', kind: 'quiz-request', content: label }, entry);
      renderQuiz(turn.answer, entry, index);
    }
    markHasChat(contextId);
  } catch (e) {
    turn.answer.innerHTML = '';
    const msg = cleanErr(e);
    if (msg !== 'Stopped.') {
      const err = document.createElement('div');
      err.className = 'error';
      err.textContent = msg;
      turn.answer.appendChild(err);
    } else turn.el.remove();
  } finally {
    finish(requestId);
  }
}

function renderQuiz(container, entry, index) {
  const { quiz } = entry;
  const answers = entry.answers || (entry.answers = []);
  const contextId = state.ctxId;
  container.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'quiz';
  const head = document.createElement('div');
  head.className = 'quiz-head';
  head.innerHTML = '<span class="quiz-title"></span><span class="quiz-score"></span>';
  head.querySelector('.quiz-title').textContent = quiz.title;
  card.appendChild(head);

  const updateScore = () => {
    const answered = answers.filter((a) => a != null).length;
    const right = quiz.questions.filter((q, i) => answers[i] === q.answer).length;
    head.querySelector('.quiz-score').textContent = answered ? `${right} / ${answered} correct` : `${quiz.questions.length} questions`;
    footer.innerHTML = '';
    if (answered === quiz.questions.length) {
      const missed = quiz.questions.map((q, i) => ({ q, i })).filter(({ q, i }) => answers[i] !== q.answer);
      const msg = document.createElement('div');
      msg.className = 'quiz-final';
      msg.textContent = missed.length ? `You got ${right} of ${quiz.questions.length}.` : `All ${quiz.questions.length} right. Nice.`;
      footer.appendChild(msg);
      if (missed.length) {
        footer.appendChild(chip('Go over what I missed', () => {
          const list = missed.map(({ q, i }) => `- "${q.q}" (I picked "${q.options[answers[i]]}", the answer was "${q.options[q.answer]}")`).join('\n');
          askQuestion(`Help me understand the quiz questions I got wrong, so I don't make these mistakes again:\n${list}`);
        }));
      }
      footer.appendChild(chip('New quiz', () => startQuiz(), 'chip-quiz'));
    }
  };

  quiz.questions.forEach((q, qi) => {
    const block = document.createElement('div');
    block.className = 'quiz-q';
    const title = document.createElement('div');
    title.className = 'quiz-q-text';
    title.innerHTML = '<span class="qn"></span><span class="qt"></span>';
    title.querySelector('.qn').textContent = qi + 1;
    title.querySelector('.qt').textContent = q.q;
    block.appendChild(title);
    const opts = document.createElement('div');
    opts.className = 'quiz-opts';
    const expl = document.createElement('div');
    expl.className = 'quiz-expl';

    const reveal = (animate) => {
      const picked = answers[qi];
      opts.querySelectorAll('button').forEach((b, oi) => {
        b.disabled = true;
        b.classList.toggle('correct', oi === q.answer);
        b.classList.toggle('wrong', oi === picked && picked !== q.answer);
        b.classList.toggle('dim', oi !== q.answer && oi !== picked);
      });
      expl.innerHTML = `<div class="verdict ${picked === q.answer ? 'ok' : 'no'}">${picked === q.answer ? 'Correct' : 'Not quite'}</div>`;
      const body = document.createElement('div');
      body.innerHTML = toHtml(q.explanation || '');
      expl.appendChild(body);
      expl.classList.add('shown');
      if (animate) expl.classList.add('pop');
    };

    q.options.forEach((o, oi) => {
      const b = document.createElement('button');
      b.className = 'quiz-opt';
      b.innerHTML = '<span class="ol"></span><span class="ot"></span>';
      b.querySelector('.ol').textContent = LETTERS[oi];
      b.querySelector('.ot').textContent = o;
      b.onclick = () => {
        if (answers[qi] != null) return;
        answers[qi] = oi;
        reveal(true);
        updateScore();
        api.quizAnswer({ contextId, index, answers: [...Array(quiz.questions.length)].map((_, i) => answers[i] ?? null) });
      };
      opts.appendChild(b);
    });
    block.append(opts, expl);
    card.appendChild(block);
    if (answers[qi] != null) reveal(false);
  });

  const footer = document.createElement('div');
  footer.className = 'quiz-footer';
  card.appendChild(footer);
  container.appendChild(card);
  updateScore();
}

$('#quiz-btn').addEventListener('click', () => startQuiz());

// ---------------------------------------------------------------------------
// New slides, changes from the quick-ask bar
// ---------------------------------------------------------------------------
function showToast(build) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = 'toast';
  build(t, () => { t.classList.add('out'); setTimeout(() => t.remove(), 250); });
  box.appendChild(t);
  setTimeout(() => { if (t.isConnected) { t.classList.add('out'); setTimeout(() => t.remove(), 250); } }, 20000);
}

api.onLibraryNew(async ({ items, autoRead }) => {
  await refreshLibrary();
  if (isScope() && !state.activeRequest) openContext(state.ctxId); // the scope may have grown
  showToast((t, close) => {
    const head = document.createElement('div');
    head.className = 'toast-head';
    head.textContent = items.length === 1 ? 'New lecture' : `${items.length} new lectures`;
    t.appendChild(head);
    for (const it of items.slice(0, 4)) {
      const row = document.createElement('button');
      row.className = 'toast-row';
      row.innerHTML = '<span class="tt"></span><span class="tc"></span>';
      row.querySelector('.tt').textContent = (it.number != null ? it.number + '. ' : '') + it.title;
      row.querySelector('.tc').textContent = splitCourse(it.course).title;
      row.onclick = () => { close(); openContext(it.id); };
      t.appendChild(row);
    }
    if (autoRead && items.some((i) => i.numbered)) {
      const note = document.createElement('div');
      note.className = 'toast-note';
      note.textContent = 'Reading figures and handwriting in the background.';
      t.appendChild(note);
    }
    const x = document.createElement('button');
    x.className = 'toast-x';
    x.textContent = '×';
    x.onclick = close;
    t.appendChild(x);
  });
});
api.onLibraryChanged(() => refreshLibrary());
api.onOpenContext((id) => openContext(id));
api.onHistoryChanged(async ({ contextId }) => {
  markHasChat(contextId);
  if (contextId !== state.ctxId || state.activeRequest) return;
  const data = await api.openContext(contextId).catch(() => null);
  if (data && data.history.length > state.history.length) {
    state.history = data.history;
    renderThread();
  }
});

// ---------------------------------------------------------------------------
// Screenshots and images
// ---------------------------------------------------------------------------
function renderAttachments() {
  const box = $('#attachments');
  box.innerHTML = '';
  if (state.slide && state.ctx?.kind === 'lecture') {
    const chip = document.createElement('div');
    chip.className = 'slide-chip';
    chip.title = 'Questions are about this slide. Click × to ask about the whole lecture.';
    const thumb = deck.copyThumb(state.slide, 46);
    if (thumb) chip.appendChild(thumb);
    const t = document.createElement('div');
    t.innerHTML = '<strong></strong><span></span>';
    t.querySelector('strong').textContent = `Slide ${state.slide}`;
    t.querySelector('span').textContent = followOn() ? 'following your screen' : '“this slide” means this one';
    chip.appendChild(t);
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.onclick = () => api.setSlide(state.ctxId, null);
    chip.appendChild(x);
    box.appendChild(chip);
  }
  state.attachments.forEach((att, i) => {
    const el = document.createElement('div');
    el.className = 'attach';
    const img = document.createElement('img');
    img.src = att.thumb;
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.onclick = () => { state.attachments.splice(i, 1); renderAttachments(); };
    el.append(img, x);
    box.appendChild(el);
  });
  box.classList.toggle('hidden', !box.children.length);
}

async function addImageDataUrl(dataUrl) {
  if (state.attachments.length >= 4) { showNotice('You can attach up to 4 images per question.'); return; }
  const img = await api.prepareImage(dataUrl);
  if (img) { state.attachments.push(img); renderAttachments(); $('#question').focus(); }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
}

$('#shot-btn').addEventListener('click', async () => {
  if (!state.ctxId) return;
  try {
    const img = await api.captureRegion();
    if (img) { state.attachments.push(img); renderAttachments(); }
  } catch (e) { showNotice(cleanErr(e)); }
  $('#question').focus();
});

$('#question').addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  for (const f of files) await addImageDataUrl(await readFileAsDataUrl(f));
});

const thread = $('#thread');
['dragenter', 'dragover'].forEach((t) => thread.addEventListener(t, (e) => {
  if (!state.ctxId || ![...(e.dataTransfer?.items || [])].some((i) => i.type.startsWith('image/'))) return;
  e.preventDefault();
  thread.classList.add('dragging');
}));
['dragleave', 'drop'].forEach((t) => thread.addEventListener(t, () => thread.classList.remove('dragging')));
thread.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length || !state.ctxId) return;
  e.preventDefault();
  for (const f of files) await addImageDataUrl(await readFileAsDataUrl(f));
});

function openImage(src) {
  const ov = $('#slide-viewer');
  const canvas = $('#viewer-canvas');
  const img = new Image();
  img.onload = () => {
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    $('#viewer-label').textContent = 'Screenshot';
    ov.querySelector('.viewer-bar').classList.add('image-only');
    ov.classList.remove('hidden');
  };
  img.src = src;
}

// ---------------------------------------------------------------------------
// Dictation: macOS's own (press the mic button, or the 🎤 / Fn key twice)
// ---------------------------------------------------------------------------
$('#mic-btn').addEventListener('click', async () => {
  $('#question').focus();
  const ok = await api.startDictation();
  if (!ok) showNotice('Dictation isn’t available. Turn it on in System Settings → Keyboard → Dictation.');
});

// ---------------------------------------------------------------------------
// Slides: the strip beside the chat, the viewer, and auto-follow
// ---------------------------------------------------------------------------
const deck = new SlideDeck();
let thumbObserver = null;
const followOn = () => localStorage.getItem('autoFollow') === '1';

async function setupSlides() {
  const isLecture = state.ctx?.kind === 'lecture';
  $('#slides-btn').classList.toggle('hidden', !isLecture);
  $('#slides-btn').classList.toggle('on', isLecture && state.slidesOpen);
  $('#slides-panel').classList.toggle('hidden', !isLecture || !state.slidesOpen);
  if (!isLecture) { deck.close(); api.stopFollow(); return; }
  if (followOn()) startFollowing(); else api.stopFollow();
  $('#follow-toggle').checked = followOn();
  if (!state.slidesOpen) return;
  const id = state.ctxId;
  try {
    const bytes = await api.lecturePdf(id);
    if (!bytes || state.ctxId !== id) return;
    await deck.load(id, bytes);
  } catch { $('#slides-list').innerHTML = '<div class="follow-status">These slides couldn’t be drawn.</div>'; return; }
  if (state.ctxId !== id) return;
  const list = $('#slides-list');
  list.innerHTML = '';
  thumbObserver?.disconnect();
  thumbObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const el = en.target;
      thumbObserver.unobserve(el);
      const n = Number(el.dataset.n);
      const canvas = el.querySelector('canvas');
      deck.render(n, canvas, 186).then(() => { deck.thumbs.set(n, canvas); if (n === state.slide) renderAttachments(); }).catch(() => {});
    }
  }, { root: list, rootMargin: '400px' });
  for (let n = 1; n <= deck.count; n++) {
    const el = document.createElement('div');
    el.className = 'slide-thumb' + (n === state.slide ? ' current' : '');
    el.dataset.n = n;
    el.innerHTML = '<canvas></canvas><span class="n"></span>';
    el.querySelector('.n').textContent = n;
    el.title = 'Click: ask about this slide · Double-click: open it large';
    el.onclick = () => api.setSlide(state.ctxId, state.slide === n ? null : n);
    el.ondblclick = () => openSlideViewer(n);
    list.appendChild(el);
    thumbObserver.observe(el);
  }
  scrollToSlide(state.slide);
}

function scrollToSlide(n) {
  if (!n) return;
  const el = document.querySelector(`.slide-thumb[data-n="${n}"]`);
  el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

api.onSlideChanged(({ contextId, n }) => {
  if (contextId !== state.ctxId) return;
  state.slide = n;
  document.querySelectorAll('.slide-thumb').forEach((el) => el.classList.toggle('current', Number(el.dataset.n) === n));
  scrollToSlide(n);
  renderAttachments();
});

$('#slides-btn').addEventListener('click', () => {
  state.slidesOpen = !state.slidesOpen;
  localStorage.setItem('slidesOpen', state.slidesOpen ? '1' : '0');
  setupSlides();
});

function moveSlide(delta) {
  if (state.ctx?.kind !== 'lecture' || !deck.count) return;
  const n = Math.min(deck.count, Math.max(1, (state.slide || (delta > 0 ? 0 : deck.count + 1)) + delta));
  api.setSlide(state.ctxId, n);
}

let viewerN = null;
async function openSlideViewer(n) {
  viewerN = n;
  $('#slide-viewer .viewer-bar').classList.remove('image-only');
  $('#viewer-label').textContent = `Slide ${n} of ${deck.count}`;
  $('#slide-viewer').classList.remove('hidden');
  await deck.render(n, $('#viewer-canvas'), Math.min(1000, window.innerWidth * 0.85));
}
$('#viewer-prev').addEventListener('click', () => viewerN > 1 && openSlideViewer(viewerN - 1));
$('#viewer-next').addEventListener('click', () => viewerN < deck.count && openSlideViewer(viewerN + 1));
$('#viewer-ask').addEventListener('click', () => { api.setSlide(state.ctxId, viewerN); $('#slide-viewer').classList.add('hidden'); $('#question').focus(); });
$('#slide-viewer').addEventListener('click', (e) => { if (e.target.id === 'slide-viewer') $('#slide-viewer').classList.add('hidden'); });

// Auto-follow
async function startFollowing() {
  const r = await api.startFollow(state.ctxId);
  showFollowStatus(r.status);
}
$('#follow-toggle').addEventListener('change', (e) => {
  localStorage.setItem('autoFollow', e.target.checked ? '1' : '0');
  if (e.target.checked) startFollowing(); else { api.stopFollow(); showFollowStatus('off'); }
  renderAttachments();
});
function showFollowStatus(status) {
  const el = $('#follow-status');
  el.className = 'follow-status';
  if (!followOn() || status === 'off') { el.classList.add('hidden'); return; }
  if (status === 'needs-permission') {
    el.innerHTML = 'Margin needs permission to see your screen. <button>Open System Settings</button>, turn on Margin under Screen Recording, then quit and reopen Margin.';
    el.querySelector('button').onclick = () => api.openScreenSettings();
  } else if (status === 'watching') {
    el.classList.add('watching');
    el.textContent = 'Following your screen. Nothing leaves your Mac.';
  } else {
    el.textContent = 'Starting…';
  }
}
api.onFollowStatus(({ status }) => showFollowStatus(status));

// ---------------------------------------------------------------------------
// Notices, composer, shortcuts
// ---------------------------------------------------------------------------
function showNotice(msg) { const n = $('#notice'); n.textContent = msg; n.classList.remove('hidden'); }
function hideNotice() { $('#notice').classList.add('hidden'); }

function autoGrow() {
  const t = $('#question');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 200) + 'px';
  updateSendState();
}
$('#question').addEventListener('input', autoGrow);
$('#question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); askQuestion($('#question').value); }
});
$('#composer').addEventListener('submit', (e) => { e.preventDefault(); askQuestion($('#question').value); });
$('#stop').addEventListener('click', stop);
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#question').focus(); }
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); moveSlide(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if (e.key === 'Escape' && !$('#slide-viewer').classList.contains('hidden')) { $('#slide-viewer').classList.add('hidden'); return; }
  if (e.key === 'Escape') {
    if (!$('#settings').classList.contains('hidden')) closeSettings();
    else if (state.activeRequest) stop();
    $('#more-menu').classList.add('hidden');
    $('#ctx-menu').classList.add('hidden');
  }
});
$('#filter').addEventListener('input', renderSidebar);

// ---------- Top bar ----------
$('#legend').addEventListener('click', async () => {
  state.settings = { ...state.settings, ...(await api.saveSettings({ colours: !state.settings.colours })) };
  applySettings();
});
async function setTheme(theme) {
  state.settings = { ...state.settings, ...(await api.saveSettings({ theme })) };
  applySettings();
}
$('#theme-btn').addEventListener('click', () => {
  const order = ['system', 'light', 'dark'];
  setTheme(order[(order.indexOf(state.settings.theme) + 1) % order.length]);
});
$('#more-btn').addEventListener('click', (e) => { e.stopPropagation(); $('#more-menu').classList.toggle('hidden'); });
document.addEventListener('click', () => $('#more-menu').classList.add('hidden'));
$('#more-menu').addEventListener('click', async (e) => {
  const action = e.target.dataset.action;
  if (!action || !state.ctxId) return;
  if (action === 'reveal') api.revealLecture(state.ctxId);
  if (action === 'clear') {
    if (!confirm('Clear this conversation? This can’t be undone.')) return;
    await api.clearContext(state.ctxId);
    state.history = [];
    for (const c of state.library.courses) {
      if (c.scopeId === state.ctxId) c.scopeHasChat = false;
      for (const l of [...c.lectures, ...c.other]) if (l.id === state.ctxId) l.hasChat = false;
    }
    renderSidebar();
    renderThread();
  }
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function applySettings() {
  const s = state.settings;
  document.body.classList.toggle('no-colours', !s.colours);
  document.body.dataset.theme = s.theme;
  document.body.dataset.font = s.font;
  document.body.dataset.size = s.textSize;
  const grid = $('#set-font');
  if (!grid.children.length) {
    for (const f of FONTS) {
      const b = document.createElement('button');
      b.className = 'font-opt';
      b.dataset.value = f.id;
      b.innerHTML = '<span class="aa">Aa</span><span class="nm"></span>';
      b.querySelector('.aa').style.fontFamily = f.css;
      b.querySelector('.nm').textContent = f.name;
      grid.appendChild(b);
    }
  }
  grid.querySelectorAll('.font-opt').forEach((b) => b.classList.toggle('on', b.dataset.value === s.font));
  document.querySelectorAll('#set-size button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.textSize));
  document.querySelectorAll('#set-theme button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.theme));
  $('#theme-btn').title = { system: 'Theme: matching your Mac', light: 'Theme: light', dark: 'Theme: dark' }[s.theme];
  $('#provider-pill').textContent = s.provider === 'apikey' ? 'API key' : 'Claude subscription';
  $('#set-folder').textContent = s.universityPath ? '…/' + s.universityPath.split('/').filter(Boolean).slice(-2).join('/') : 'Not set';
  $('#set-folder').title = s.universityPath || '';
  document.querySelectorAll('#set-provider button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.provider));
  $('#provider-field').classList.add('hidden'); // the edition decides how Claude is connected
  $('#key-field').classList.toggle('hidden', s.provider !== 'apikey');
  renderUsage(s.usage);
  renderSetup();
  $('#set-key').placeholder = s.hasApiKey ? '•••••••• saved (type to replace)' : 'sk-ant-…';
  $('#provider-help').textContent = s.provider === 'apikey'
    ? 'Billed to your Anthropic Console account at API rates.'
    : 'Uses your Claude plan through Claude Code. Sign in once by running `claude` in Terminal.';
  const sel = $('#set-model');
  if (!sel.options.length) for (const [k, label] of Object.entries(s.models)) sel.add(new Option(label, k));
  sel.value = s.model;
  $('#set-colours').checked = s.colours;
  $('#set-autodeep').checked = s.autoDeep;
  $('#set-hotkey').textContent = prettyKey(s.hotkey);
  $('#set-hotkey-off').classList.toggle('hidden', s.hotkey === 'off');
  document.querySelectorAll('#set-style button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.answerStyle));
}

function fmtTokens(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0); }
function renderUsage(u) {
  const line = $('#usage-line');
  const month = new Date().toISOString().slice(0, 7);
  if (!u || u.month !== month || state.settings.provider !== 'apikey') { line.textContent = ''; return; }
  const sent = u.input + u.cacheRead + u.cacheWrite;
  line.textContent = `This month: ${fmtTokens(sent)} tokens sent (${fmtTokens(u.cacheRead)} of them cheaply from cache), ${fmtTokens(u.output)} written, across ${u.requests} requests.`;
}
api.onUsageChanged((u) => { state.settings.usage = u; renderUsage(u); });

// First run in the API-key edition: a two-step setup on the welcome screen
function renderSetup() {
  const welcome = $('#welcome');
  if (!welcome) return;
  welcome.querySelector('.setup')?.remove();
  const s = state.settings;
  const needsKey = s.provider === 'apikey' && !s.hasApiKey;
  const needsFolder = !s.universityPath;
  if (!needsKey && !needsFolder) return;
  const box = document.createElement('div');
  box.className = 'setup';
  const step = (n, done, title, sub, label, fn) => {
    const el = document.createElement('div');
    el.className = 'setup-step' + (done ? ' done' : '');
    el.innerHTML = '<span class="n"></span><span class="t"><strong></strong><span class="sub"></span></span>';
    el.querySelector('.n').textContent = done ? '✓' : n;
    el.querySelector('strong').textContent = title;
    el.querySelector('.sub').textContent = sub;
    if (!done) { const b = document.createElement('button'); b.className = 'btn primary'; b.textContent = label; b.onclick = fn; el.appendChild(b); }
    box.appendChild(el);
  };
  step(1, !needsFolder, 'Choose your courses folder', 'One subfolder per course, with lecture PDFs inside.', 'Choose…', () => $('#set-choose').click());
  if (s.provider === 'apikey') step(2, !needsKey, 'Connect your Anthropic API key', 'Your own key, billed to your own account.', 'Connect', () => { openSettings(); $('#set-key').focus(); });
  welcome.appendChild(box);
}

function openSettings() { $('#settings').classList.remove('hidden'); }
async function closeSettings() {
  const key = $('#set-key').value;
  if (key) { state.settings = { ...state.settings, ...(await api.saveSettings({ apiKey: key })) }; $('#set-key').value = ''; }
  $('#settings').classList.add('hidden');
  applySettings();
}

async function saveAndApply(patch) {
  state.settings = { ...state.settings, ...(await api.saveSettings(patch)) };
  applySettings();
}

$('#set-key-test').addEventListener('click', async () => {
  const status = $('#key-status');
  status.className = 'help';
  status.textContent = 'Checking with Anthropic…';
  const r = await api.testApiKey($('#set-key').value);
  if (r.ok) {
    $('#set-key').value = '';
    state.settings = { ...state.settings, ...r.settings };
    applySettings();
    status.className = 'help ok';
    status.textContent = 'Connected. Your key works.';
  } else {
    status.className = 'help bad';
    status.textContent = r.message;
  }
});

$('#open-settings').addEventListener('click', openSettings);
$('#set-close').addEventListener('click', closeSettings);
$('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') closeSettings(); });
$('#set-choose').addEventListener('click', async () => {
  const r = await api.chooseFolder();
  if (r) { state.settings = { ...state.settings, ...r }; applySettings(); refreshLibrary(); }
});
$('#set-provider').addEventListener('click', (e) => { if (e.target.dataset.value) saveAndApply({ provider: e.target.dataset.value }); });
$('#set-model').addEventListener('change', (e) => saveAndApply({ model: e.target.value }));
$('#set-colours').addEventListener('change', (e) => saveAndApply({ colours: e.target.checked }));
$('#set-autodeep').addEventListener('change', (e) => saveAndApply({ autoDeep: e.target.checked }));
$('#set-style').addEventListener('click', (e) => { if (e.target.dataset.value) saveAndApply({ answerStyle: e.target.dataset.value }); });

// ---------- Recording the quick-ask shortcut ----------
function prettyKey(acc) {
  if (!acc || acc === 'off') return 'Off';
  return acc.split('+').map((k) => ({ CommandOrControl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Space: 'Space' }[k] || k)).join(' ');
}
function keyName(e) {
  const c = e.code;
  if (/^Key[A-Z]$/.test(c)) return c.slice(3);
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (/^F\d{1,2}$/.test(c)) return c;
  return { Space: 'Space', Period: '.', Comma: ',', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', Enter: 'Return' }[c] || null;
}
let recording = false;
async function stopRecording() {
  recording = false;
  $('#set-hotkey').classList.remove('recording');
  await api.pauseHotkey(false);
  applySettings();
  const st = await api.hotkeyStatus();
  $('#hotkey-help').textContent = st.key !== 'off' && !st.registered
    ? 'That shortcut is already taken by another app. Pick a different one.'
    : 'Opens a small ask bar on top of anything, even a full-screen lecture video. Click the shortcut, then press the keys you want.';
}
$('#set-hotkey').addEventListener('click', async () => {
  if (recording) return stopRecording();
  recording = true;
  await api.pauseHotkey(true);
  $('#set-hotkey').classList.add('recording');
  $('#set-hotkey').textContent = 'Press your shortcut…';
});
document.addEventListener('keydown', async (e) => {
  if (!recording) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === 'Escape') return stopRecording();
  const key = keyName(e);
  const mods = [e.metaKey && 'Command', e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  if (!key || !mods.some((m) => m !== 'Shift')) {
    $('#set-hotkey').textContent = mods.length ? prettyKey([...mods, '…'].join('+')) : 'Press your shortcut…';
    return;
  }
  state.settings = { ...state.settings, ...(await api.saveSettings({ hotkey: [...mods, key].join('+') })) };
  stopRecording();
}, true);
$('#set-hotkey-off').addEventListener('click', () => saveAndApply({ hotkey: 'off' }));
$('#set-font').addEventListener('click', (e) => { const v = e.target.closest('.font-opt')?.dataset.value; if (v) saveAndApply({ font: v }); });
$('#set-size').addEventListener('click', (e) => { if (e.target.dataset.value) saveAndApply({ textSize: e.target.dataset.value }); });
$('#set-theme').addEventListener('click', (e) => { if (e.target.dataset.value) setTheme(e.target.dataset.value); });

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  state.settings = await api.getSettings();
  applySettings();
  await refreshLibrary();
  if (!state.settings.universityPath) openSettings();
  else if (state.settings.lastLectureId) openContext(state.settings.lastLectureId).catch(() => {});
  window.addEventListener('focus', refreshLibrary); // pick up newly added slides
})();
