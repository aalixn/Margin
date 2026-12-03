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
  expanded: new Set(), // other courses you opened this session (the open lecture's course is always shown)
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
    const isOpen = state.ctxId && (course.scopeId === state.ctxId || [...course.lectures, ...course.other].some((l) => l.id === state.ctxId));
    const shut = state.collapsed.has(course.name) || (state.ctxId && !isOpen && !state.expanded.has(course.name));
    wrap.className = 'course' + (shut && !filter ? ' collapsed' : '');
    const head = document.createElement('button');
    head.className = 'course-head';
    head.innerHTML = `<span class="course-name"></span><span class="course-code"></span><span class="chev">▾</span>`;
    head.querySelector('.course-name').textContent = title;
    head.querySelector('.course-code').textContent = code;
    head.onclick = () => {
      const opening = wrap.classList.contains('collapsed');
      if (opening) { state.collapsed.delete(course.name); state.expanded.add(course.name); }
      else { state.collapsed.add(course.name); state.expanded.delete(course.name); }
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
      li.innerHTML = `<span class="num"></span><span class="t"></span>`;
      const p = l.progress;
      if (p && p.score > 0) {
        const C = 2 * Math.PI * 5.5;
        const ring = document.createElement('span');
        ring.className = 'prog' + (p.score >= 0.99 ? ' full' : '');
        ring.innerHTML = `<svg viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" class="bg"/><circle cx="7" cy="7" r="5.5" class="fg" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - p.score)).toFixed(2)}"/></svg>`;
        ring.title = [p.asked ? `Asked ${p.asked} question${p.asked === 1 ? '' : 's'}` : 'No questions yet', p.read ? 'Fully read' : 'Text only', p.best ? `Best quiz ${p.best.right}/${p.best.total}` : 'Not quizzed yet'].join(' · ');
        li.appendChild(ring);
      }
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
  try { state.library = await api.scanLibrary(); } catch (e) { showNotice(cleanErr(e)); return; }
  renderSidebar();
}

// ---------------------------------------------------------------------------
// Opening a lecture or exam scope
// ---------------------------------------------------------------------------
function setComposerEnabled(on) {
  $('#question').disabled = !on;
  $('#question').placeholder = isScope() ? 'Ask across these lectures…' : 'Ask about this lecture…';
  $('#shot-btn').disabled = !on;
  $('#mic-btn').disabled = !on;
  updateSendState();
}

function updateSendState() {
  const busy = !!state.activeRequest || !!state.syncing;
  $('#send').classList.toggle('hidden', busy);
  $('#stop').classList.toggle('hidden', !busy);
  $('#send').disabled = busy || !state.ctxId || !$('#question').value.trim();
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
  const prevCourse = state.ctx?.course;
  document.querySelectorAll('.lecture').forEach((el) => el.classList.toggle('active', el.dataset.id === id));
  if (prevCourse !== data.course) renderSidebar();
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
  clearQuote();
  stopSpeaking();
  $('#thread').classList.toggle('lecture-ctx', data.kind === 'lecture');
  state.quizzes = null;
  state.quizRun = null;
  setView('chat');
  renderThread();
  renderChatsBtn();
  refreshQuizBadge();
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
  for (const s of (isScope() ? SCOPE_SUGGESTIONS : LECTURE_SUGGESTIONS).slice(0, 3)) chips.appendChild(chip(s, () => askQuestion(s)));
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
    if (m.kind === 'quiz-request' || m.kind === 'quiz') { turn = null; return; }
    if (m.role === 'user') {
      turn = addTurn(m.content, m.kind === 'quiz-request', { images: m.images, slide: m.slide, quote: m.quote });
      turn.el.dataset.msg = i;
    } else if (turn) {
      turn.el.dataset.amsg = i;
      {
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
  turn.dataset.question = question;
  const q = document.createElement('div');
  q.className = 'q' + (isQuiz ? ' q-quiz' : '');
  const qBody = document.createElement('div');
  qBody.className = 'q-body';
  if (extras.quote) {
    const bq = document.createElement('div');
    bq.className = 'q-quote';
    bq.textContent = extras.quote;
    qBody.appendChild(bq);
  }
  qBody.appendChild(document.createTextNode(question));
  q.appendChild(qBody);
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

const ICONS = {
  where: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7 17h6M10 13.5V17"/><circle cx="10" cy="8.5" r="1.6" fill="currentColor" stroke="none"/></svg>',
  cards: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="5.5" width="11" height="11" rx="2"/><path d="M6.5 3.5h8a2 2 0 0 1 2 2v8"/><path d="M8.5 8.5v5M6 11h5"/></svg>',
  copy: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="6.5" y="6.5" width="10" height="10" rx="2"/><path d="M13.5 6.5v-1a2 2 0 0 0-2-2h-6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h1"/></svg>',
  speak: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5h3l4-3.5v12l-4-3.5h-3z"/><path d="M13.5 7.2a4 4 0 0 1 0 5.6M15.6 5a7 7 0 0 1 0 10"/></svg>',
  stop: '<svg viewBox="0 0 20 20" width="16" height="16"><g class="eq" fill="currentColor"><rect x="4" y="6" width="2.4" height="8" rx="1"/><rect x="8.8" y="3.5" width="2.4" height="13" rx="1"/><rect x="13.6" y="7" width="2.4" height="6" rx="1"/></g></svg>',
  check: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 10.5 3.5 3.5 7.5-8"/></svg>',
};

function iconButton(icon, title, onclick) {
  const b = document.createElement('button');
  b.className = 'icon-act';
  b.innerHTML = ICONS[icon];
  b.title = title;
  b.setAttribute('aria-label', title);
  b.onclick = onclick;
  return b;
}

function addTurnActions(turn, text, question, model, index, tokens) {
  const bar = document.createElement('div');
  bar.className = 'turn-actions';
  const answeredBy = model && MODEL_NAMES[model] ? `Answered by ${MODEL_NAMES[model]}` + (tokens ? ` · ${fmtTokens(tokens)} tokens` : '') : '';
  const next = NEXT_MODEL[model];
  if (next && Number.isInteger(index)) {
    const more = document.createElement('button');
    more.className = 'follow more-btn';
    more.innerHTML = '<span>More detail</span><span class="more-model"></span>';
    more.querySelector('.more-model').textContent = MODEL_NAMES[next];
    more.title = `Answer this again in full with ${MODEL_NAMES[next]}` + (answeredBy ? ` (${answeredBy.toLowerCase()})` : '');
    more.onclick = () => askQuestion(question, undefined, { model: next, replace: { turn, index } });
    bar.appendChild(more);
  }

  // Follow-ups live in one small menu
  const fu = document.createElement('button');
  fu.className = 'follow followup-btn';
  fu.innerHTML = 'Follow up <span class="caret">▾</span>';
  fu.onclick = (e) => {
    e.stopPropagation();
    const menu = $('#followup-menu');
    if (!menu.classList.contains('hidden') && menu._owner === fu) { menu.classList.add('hidden'); return; }
    menu.innerHTML = '';
    menu._owner = fu;
    const item = (label, sub, act) => {
      const b = document.createElement('button');
      b.innerHTML = '<span class="fm-label"></span><span class="fm-sub"></span>';
      b.querySelector('.fm-label').textContent = label;
      b.querySelector('.fm-sub').textContent = sub;
      b.onclick = () => { menu.classList.add('hidden'); act(); };
      menu.appendChild(b);
    };
    item('Simpler', 'Explain it again more simply', () => askQuestion(FOLLOW_UPS[0][1]));
    item('Go deeper', 'The mechanism and how it connects', () => askQuestion(FOLLOW_UPS[1][1], undefined, { depth: 'full' }));
    item('Example', 'A concrete example', () => askQuestion(FOLLOW_UPS[2][1]));
    item('Quiz me on this', '3 questions on just this answer', () => startQuiz({ count: 3, focus: `only what you explained in your answer to my question "${(question || '').slice(0, 300)}"` }));
    const r = fu.getBoundingClientRect();
    menu.classList.remove('hidden');
    const h = menu.offsetHeight;
    menu.style.left = `${r.left}px`;
    menu.style.top = `${r.bottom + 6 + h > window.innerHeight - 8 ? r.top - h - 6 : r.bottom + 6}px`;
  };
  bar.appendChild(fu);

  const sep = document.createElement('span');
  sep.className = 'sep';
  bar.appendChild(sep);
  if (state.ctx?.kind === 'lecture') {
    bar.appendChild(iconButton('where', 'Show me where: open the slides this came from (you can also click a plain sentence)', () => showWhere(text)));
  }
  if (state.cardNote && !isScope()) {
    const cb = iconButton('cards', `Make cards for “${state.cardNote.name}”`, () => openCardsPanel(turn, question, text));
    cb.classList.add('accent');
    bar.appendChild(cb);
  }
  const sp = iconButton('speak', 'Read aloud', () => speakAnswer(turn.el, sp));
  bar.appendChild(sp);
  const copy = iconButton('copy', 'Copy answer', async () => {
    await navigator.clipboard.writeText(toPlain(text));
    copy.innerHTML = ICONS.check;
    copy.title = 'Copied';
    setTimeout(() => { copy.innerHTML = ICONS.copy; copy.title = 'Copy answer'; }, 1200);
  });
  bar.appendChild(copy);
  if (!next && answeredBy) bar.title = answeredBy;
  turn.el.appendChild(bar);
}

// AnkiPapers cards from an answer (personal edition) — see cards-editor.js
// Loaded only when used: the public download doesn't include the card editor
async function openCardsPanel(turn, question, answer, extra = {}) {
  const { openCardsPanel: openCards } = await import('./cards-editor.js');
  openCards(turn, {
    api, contextId: state.ctxId, question, answer, noteName: state.cardNote?.name, cleanErr,
    onAdded: (n) => { if (state.cardNote) state.cardNote.count = (state.cardNote.count || 0) + n; extra.onAdded?.(n); },
  });
}

let progressTimer = null;
function markHasChat(id) {
  for (const c of state.library?.courses || []) {
    if (c.scopeId === id) c.scopeHasChat = true;
    for (const l of [...c.lectures, ...c.other]) if (l.id === id) l.hasChat = true;
  }
  renderSidebar();
  refreshProgress();
}
// Re-read study progress (questions, full reads, quiz scores) so the sidebar rings stay current
function refreshProgress() {
  clearTimeout(progressTimer);
  progressTimer = setTimeout(async () => {
    const lib = await api.scanLibrary().catch(() => null);
    if (!lib) return;
    const byId = new Map();
    for (const c of lib.courses) for (const l of [...c.lectures, ...c.other]) byId.set(l.id, l.progress);
    let changed = false;
    for (const c of state.library?.courses || []) for (const l of [...c.lectures, ...c.other]) {
      const p = byId.get(l.id);
      if (p && JSON.stringify(p) !== JSON.stringify(l.progress)) { l.progress = p; changed = true; }
    }
    if (changed) renderSidebar();
  }, 400);
}

// ---------------------------------------------------------------------------
// Focus mode (⌘.): hide both side panels while you watch
// ---------------------------------------------------------------------------
function toggleFocus(on = !document.body.classList.contains('focus')) {
  document.body.classList.toggle('focus', on);
  setTimeout(() => applySlidesWidth(Number(localStorage.getItem('slidesWidth')) || 214), 380);
  localStorage.setItem('focus', on ? '1' : '0');
}
if (localStorage.getItem('focus') === '1') toggleFocus(true);

// ---------------------------------------------------------------------------
// Hide / show the lecture list (⌘\\), separately from focus mode
// ---------------------------------------------------------------------------
function toggleSidebar(on = document.body.classList.contains('side-hidden')) {
  document.body.classList.toggle('side-hidden', !on);
  localStorage.setItem('sideHidden', on ? '0' : '1');
  updateTuck($('#slides-panel').classList.contains('hidden') ? 0 : $('#slides-panel').getBoundingClientRect().width);
}
$('#side-close').addEventListener('click', () => toggleSidebar(false));
$('#side-open').addEventListener('click', () => toggleSidebar(true));
if (localStorage.getItem('sideHidden') === '1') document.body.classList.add('side-hidden');

// ---------------------------------------------------------------------------
// Waiting messages: say what's happening until the first words arrive
// ---------------------------------------------------------------------------
function waitingMessages(el, { images, quote, deep, scope, more } = {}) {
  const steps = [
    more ? 'Asking a stronger model…' : quote ? 'Looking at that part…' : images ? 'Looking at your screenshot…' : scope ? 'Reading across your lectures…' : 'Reading your slides…',
    deep ? 'Checking the figures and your notes…' : 'Finding what your lecture says…',
    'Filling in the background…',
    'Writing…',
  ];
  el.innerHTML = '<div class="waiting"><span class="w-dot"></span><span class="w-text"></span></div>';
  const text = el.querySelector('.w-text');
  let i = 0;
  const show = () => {
    text.classList.remove('in'); void text.offsetWidth;
    text.textContent = steps[Math.min(i, steps.length - 1)];
    text.classList.add('in');
    i++;
  };
  show();
  const timer = setInterval(() => { if (!el.querySelector('.waiting')) return clearInterval(timer); if (i < steps.length) show(); }, 1500);
}

// ---------------------------------------------------------------------------
// Read answers aloud (macOS voices), highlighting the sentence being read
// ---------------------------------------------------------------------------
let speaking = null;
function bestVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
  const score = (v) => (/premium/i.test(v.name) ? 4 : /enhanced/i.test(v.name) ? 3 : 0) + (/^(Ava|Zoe|Evan|Samantha|Allison|Tom|Susan)/.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0) + (/en-(CA|US)/i.test(v.lang) ? 1 : 0);
  return voices.sort((a, b) => score(b) - score(a))[0] || null;
}
function sentenceRanges(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ n, start: text.length }); text += n.textContent; }
  const out = [];
  const re = /[^.!?\n]+[.!?]*(\s+|$)/g;
  for (const m of text.matchAll(re)) {
    const s = m[0].trim();
    if (s.length < 2) continue;
    const a = m.index + m[0].indexOf(s);
    const b = a + s.length;
    const at = (pos) => { let k = nodes.length - 1; while (k > 0 && nodes[k].start > pos) k--; return [nodes[k].n, pos - nodes[k].start]; };
    const r = document.createRange();
    const [sn, so] = at(a); const [en, eo] = at(b - 1);
    r.setStart(sn, so); r.setEnd(en, Math.min(eo + 1, en.textContent.length));
    out.push({ text: s, range: r });
  }
  return out;
}
function stopSpeaking() {
  if (!speaking) return;
  speaking.cancelled = true;
  speechSynthesis.cancel();
  clearTimeout(speaking.timer);
  try { CSS.highlights.delete('speaking'); } catch {}
  speaking.btn?.classList.remove('playing');
  if (speaking.btn) { speaking.btn.innerHTML = ICONS.speak; speaking.btn.title = 'Read aloud'; }
  speaking = null;
}
function speakAnswer(turnEl, btn) {
  if (speaking?.btn === btn) return stopSpeaking();
  stopSpeaking();
  const sentences = sentenceRanges(turnEl.querySelector('.a'));
  if (!sentences.length) return;
  const voice = bestVoice();
  const rate = Number(localStorage.getItem('speakRate') || 1);
  speaking = { btn, cancelled: false, timer: null };
  btn.classList.add('playing');
  btn.innerHTML = ICONS.stop;
  btn.title = 'Stop reading';
  const me = speaking;
  const say = (i) => {
    if (me.cancelled) return;
    if (i >= sentences.length) { stopSpeaking(); return; }
    try { CSS.highlights.set('speaking', new Highlight(sentences[i].range)); } catch {}
    if (voice) {
      const u = new SpeechSynthesisUtterance(sentences[i].text);
      u.voice = voice; u.rate = rate;
      u.onend = () => say(i + 1);
      u.onerror = () => say(i + 1);
      speechSynthesis.speak(u);
    } else {
      // no voice available (preview builds): step through at reading pace
      me.timer = setTimeout(() => say(i + 1), Math.max(900, sentences[i].text.split(/\s+/).length * 240 / rate));
    }
  };
  say(0);
}



// replace: { turn, index } re-answers an earlier question in place (used by "More detail")
async function askQuestion(question, kind, { model, replace, depth, quote, screen } = {}) {
  question = question.trim();
  if (!question || !state.ctxId || state.activeRequest || state.syncing) return;
  hideNotice();
  if (!replace) { $('#question').value = ''; autoGrow(); }

  const images = replace ? [] : state.attachments.slice();
  if (!replace) { state.attachments = []; renderAttachments(); }
  let screenShot = false;
  if (screen && !replace && trackMode() === 'ask' && state.ctx?.kind === 'lecture') {
    state.syncing = true;
    updateSendState();
    try {
      const shot = await syncToScreen();
      if (shot) { images.unshift(shot); screenShot = true; }
    } finally { state.syncing = false; }
  }
  const slideAtAsk = screenShot ? null : state.slide;
  const turn = replace ? replace.turn : addTurn(question, false, { images: images.map((i) => i.thumb), slide: slideAtAsk, quote });
  if (replace) turn.el.querySelector('.turn-actions')?.remove();
  waitingMessages(turn.answer, { images: images.length > 0, quote: !!quote, deep: state.ctx?.lectures?.some((l) => l.deep === 'done'), scope: isScope(), more: !!replace });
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
          else { state.history.push({ role: 'user', content: question, images: images.map((i) => i.thumb), slide: slideAtAsk, ...(quote ? { quote } : {}) }, { role: 'assistant', content: text, model }); index = state.history.length - 1; }
          noteChatActivity(question);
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
    await api.ask({ requestId, contextId, question, kind, model, quote, screenShot, depth: replace ? 'full' : depth, replaceIndex: replace?.index, images: images.map(({ mediaType, data, thumb }) => ({ mediaType, data, thumb })) });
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
// Quiz: its own tab, one question at a time
// ---------------------------------------------------------------------------
function setView(view) {
  state.view = view;
  const quiz = view === 'quiz';
  $('#view-tabs').classList.toggle('hidden', !state.ctxId);
  document.querySelectorAll('#view-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  $('#thread').classList.toggle('hidden', quiz);
  $('#composer-wrap').classList.toggle('hidden', quiz);
  $('#quiz-view').classList.toggle('hidden', !quiz);
  if (quiz) renderQuizView();
}
document.querySelectorAll('#view-tabs button[data-view="quiz"]').forEach((b) => b.addEventListener('click', () => { if (state.ctxId) setView('quiz'); }));

async function refreshQuizBadge() {
  if (!state.ctxId) return;
  const id = state.ctxId;
  const n = await api.missedCount(id).catch(() => 0);
  if (state.ctxId !== id) return;
  state.missedCount = n;
  const badge = $('#quiz-badge');
  badge.textContent = n;
  badge.title = `${n} question${n === 1 ? '' : 's'} to retry`;
  badge.classList.toggle('hidden', !n);
}

const qv = () => $('#quiz-view');
function qEl(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const scoreOf = (q) => {
  const answered = (q.answers || []).filter((a) => a != null).length;
  const right = q.questions.filter((x, i) => q.answers?.[i] === x.answer).length;
  return { answered, right, total: q.questions.length, done: answered === q.questions.length };
};

async function renderQuizView() {
  if (state.view !== 'quiz') return;
  if (state.quizRun) return renderQuizRun();
  const id = state.ctxId;
  if (!state.quizzes) state.quizzes = await api.listQuizzes(id).catch(() => []);
  if (state.ctxId !== id || state.view !== 'quiz' || state.quizRun) return;
  const wrap = qv();
  wrap.innerHTML = '';
  const inner = qEl('div', 'qz-inner');
  const head = qEl('div', 'qz-home-head');
  head.append(qEl('h2', null, 'Quiz yourself'), qEl('p', null, isScope() ? 'Questions drawn from every lecture in this exam’s scope.' : 'Questions drawn from this lecture’s slides.'));
  inner.appendChild(head);

  const start = qEl('div', 'qz-start');
  const counts = isScope() ? [8, 15] : [5, 10];
  for (const n of counts) {
    const b = qEl('button', 'qz-start-btn' + (n === counts[0] ? ' primary' : ''));
    b.innerHTML = `<span class="big">${n}</span><span>questions</span>`;
    b.onclick = () => startQuiz({ count: n });
    start.appendChild(b);
  }
  if (state.missedCount) {
    const r = qEl('button', 'qz-start-btn retry');
    r.innerHTML = `<span class="big">${state.missedCount}</span><span>Retry what I missed</span>`;
    r.onclick = async () => {
      try { const entry = await api.retryMissed(state.ctxId); state.quizzes.unshift(entry); runQuiz(entry); } catch (e) { toast(cleanErr(e)); }
    };
    start.appendChild(r);
  }
  inner.appendChild(start);
  const troubleSlot = qEl('div');
  inner.appendChild(troubleSlot);
  renderTroubles(troubleSlot);

  if (state.quizzes.length) {
    inner.appendChild(qEl('div', 'qz-section', 'Past quizzes'));
    const list = qEl('div', 'qz-list');
    for (const q of state.quizzes) {
      const sc = scoreOf(q);
      const row = qEl('div', 'qz-row');
      const open = qEl('button', 'qz-row-open');
      const t = qEl('div', 'qz-row-title', q.title);
      const meta = qEl('div', 'qz-row-meta', [relTime(q.created), `${sc.total} questions`, q.focus].filter(Boolean).join(' · '));
      const left = qEl('div');
      left.append(t, meta);
      const score = qEl('div', 'qz-row-score' + (sc.done ? (sc.right === sc.total ? ' perfect' : '') : ' partial'), sc.done ? `${sc.right}/${sc.total}` : sc.answered ? `${sc.answered}/${sc.total} done` : 'Not started');
      open.append(left, score);
      open.onclick = () => runQuiz(q);
      const del = qEl('button', 'qz-row-del', '×');
      del.title = 'Delete this quiz';
      del.onclick = async () => {
        if (!confirm(`Delete “${q.title}”?`)) return;
        state.quizzes = await api.deleteQuiz(state.ctxId, q.id);
        refreshQuizBadge().then(renderQuizView);
      };
      row.append(open, del);
      list.appendChild(row);
    }
    inner.appendChild(list);
  }
  wrap.appendChild(inner);
}

// Questions missed twice or more → offer to turn them into cards (personal edition, lecture has a paper)
async function renderTroubles(container) {
  if (!state.cardNote || isScope()) return;
  const id = state.ctxId;
  const list = await api.quizTroubles(id).catch(() => []);
  if (state.ctxId !== id || !list.length || !container.isConnected) return;
  const box = qEl('div', 'qz-trouble');
  const head = qEl('div', 'qz-trouble-head');
  head.append(qEl('div', 'qz-trouble-title', 'Keeps tripping you up'), qEl('div', 'qz-trouble-sub', `You've missed ${list.length === 1 ? 'this question' : 'these questions'} more than once. A flashcard will help it stick.`));
  box.appendChild(head);
  const ul = qEl('div', 'qz-trouble-list');
  for (const t of list.slice(0, 6)) {
    const row = qEl('div', 'qz-trouble-row');
    row.append(qEl('span', 'qz-trouble-q', t.q), qEl('span', 'qz-trouble-n', `missed ${t.misses}×`));
    ul.appendChild(row);
  }
  box.appendChild(ul);
  const make = qEl('button', 'qz-trouble-btn', list.length === 1 ? 'Make a card' : 'Make cards');
  const panelHost = qEl('div');
  make.onclick = () => {
    make.hidden = true;
    const picked = list.slice(0, 6);
    const answer = picked.map((t) => `Question: ${t.q}\nCorrect answer: ${t.answer}\nWhy: ${toPlain(t.explanation)}`).join('\n\n');
    let marked = false;
    openCardsPanel({ el: panelHost }, 'Quiz questions I keep getting wrong', answer, {
      onAdded: () => { if (!marked) { marked = true; api.markCarded(id, picked.map((t) => t.q)); } },
    });
  };
  box.append(make, panelHost);
  container.appendChild(box);
}

async function startQuiz({ count, focus } = {}) {
  if (!state.ctxId || state.activeRequest) return;
  hideNotice();
  setView('quiz');
  count = count || QUIZ_COUNT[state.ctx.kind];
  const requestId = crypto.randomUUID();
  const contextId = state.ctxId;
  state.quizRun = { loading: true, requestId };
  renderQuizRun();
  state.activeRequest = { id: requestId, onDelta() {}, onDone() {}, onError() {} };
  updateSendState();
  try {
    const entry = await api.quiz({ requestId, contextId, count, focus });
    if (state.ctxId !== contextId) return;
    (state.quizzes || (state.quizzes = [])).unshift(entry);
    runQuiz(entry);
  } catch (e) {
    const msg = cleanErr(e);
    state.quizRun = null;
    if (state.ctxId === contextId) { renderQuizView(); if (msg !== 'Stopped.') toast(msg); }
  } finally {
    finish(requestId);
  }
}

function runQuiz(quiz) {
  quiz.answers = quiz.answers || [];
  const firstOpen = quiz.questions.findIndex((_, i) => quiz.answers[i] == null);
  state.quizRun = { quiz, i: firstOpen < 0 ? quiz.questions.length : firstOpen };
  setView('quiz');
  renderQuizRun();
}

function exitQuiz() {
  state.quizRun = null;
  refreshQuizBadge().then(renderQuizView);
}

function renderQuizRun() {
  const run = state.quizRun;
  const wrap = qv();
  wrap.innerHTML = '';
  const inner = qEl('div', 'qz-inner');
  wrap.appendChild(inner);

  if (run.loading) {
    const box = qEl('div', 'qz-loading');
    box.innerHTML = '<div class="thinking"><i></i><i></i><i></i></div><span>Writing your quiz…</span>';
    const cancel = qEl('button', 'qz-link', 'Cancel');
    cancel.onclick = () => { api.stop(run.requestId); };
    box.appendChild(cancel);
    inner.appendChild(box);
    return;
  }

  const { quiz } = run;
  const total = quiz.questions.length;
  const top = qEl('div', 'qz-top');
  const back = qEl('button', 'qz-link', '← All quizzes');
  back.onclick = exitQuiz;
  top.append(back, qEl('span', 'qz-top-title', quiz.title));
  inner.appendChild(top);

  if (run.i >= total) return renderQuizResults(inner, quiz);

  const bar = qEl('div', 'qz-progress');
  const fill = qEl('i');
  fill.style.width = `${(run.i / total) * 100}%`;
  bar.appendChild(fill);
  inner.append(bar, qEl('div', 'qz-count', `Question ${run.i + 1} of ${total}`));

  const q = quiz.questions[run.i];
  const card = qEl('div', 'qz-card');
  card.appendChild(qEl('div', 'qz-q', q.q));
  const opts = qEl('div', 'qz-opts');
  const expl = qEl('div', 'qz-expl');
  const next = qEl('button', 'qz-next primary', run.i + 1 < total ? 'Next question →' : 'See results →');
  next.hidden = true;
  next.onclick = () => { run.i++; renderQuizRun(); };

  const reveal = (animate) => {
    const picked = quiz.answers[run.i];
    opts.querySelectorAll('button').forEach((b, oi) => {
      b.disabled = true;
      b.classList.toggle('correct', oi === q.answer);
      b.classList.toggle('wrong', oi === picked && picked !== q.answer);
      b.classList.toggle('dim', oi !== q.answer && oi !== picked);
    });
    const dunno = picked === -1;
    expl.innerHTML = `<div class="verdict ${picked === q.answer ? 'ok' : dunno ? 'idk' : 'no'}">${picked === q.answer ? 'Correct' : dunno ? 'Here’s the answer' : 'Not quite'}</div>`;
    const body = qEl('div');
    body.innerHTML = toHtml(q.explanation || '');
    expl.appendChild(body);
    expl.classList.add('shown');
    if (animate) expl.classList.add('pop');
    idk.hidden = true;
    next.hidden = false;
    if (animate) next.focus();
  };
  const choose = (oi) => {
    if (quiz.answers[run.i] != null) return;
    quiz.answers[run.i] = oi;
    reveal(true);
    api.quizAnswer({ contextId: state.ctxId, quizId: quiz.id, answers: [...Array(total)].map((_, i) => quiz.answers[i] ?? null) });
  };
  q.options.forEach((o, oi) => {
    const b = qEl('button', 'qz-opt');
    b.append(qEl('span', 'ol', LETTERS[oi]), qEl('span', 'ot', o));
    b.onclick = () => choose(oi);
    opts.appendChild(b);
  });
  const idk = qEl('button', 'qz-idk', 'I don’t know');
  idk.title = 'Show the answer (press 0 or ?). It counts as not correct, and comes back in Retry what I missed.';
  idk.onclick = () => choose(-1);
  card.append(opts, expl, idk, next);
  inner.appendChild(card);
  inner.appendChild(qEl('div', 'qz-keys', 'A–D or 1–4 to answer · 0 or ? for I don’t know · Enter for the next question · Esc for all quizzes'));
  run.choose = choose;
  run.next = () => { if (!next.hidden) next.click(); };
  if (quiz.answers[run.i] != null) reveal(false);
}

function renderQuizResults(inner, quiz) {
  const sc = scoreOf(quiz);
  const res = qEl('div', 'qz-results');
  const pct = sc.total ? sc.right / sc.total : 0;
  res.innerHTML = `<div class="qz-ring"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" class="bg"/><circle cx="60" cy="60" r="52" class="fg" stroke-dasharray="${(2 * Math.PI * 52).toFixed(1)}" stroke-dashoffset="${(2 * Math.PI * 52 * (1 - pct)).toFixed(1)}"/></svg><div class="qz-ring-text"><b>${sc.right}</b><span>of ${sc.total}</span></div></div>`;
  res.appendChild(qEl('div', 'qz-verdict', sc.right === sc.total ? 'All right. Nice.' : pct >= 0.7 ? 'Solid. A couple to tidy up.' : 'Worth another look.'));
  const missed = quiz.questions.map((q, i) => ({ q, i })).filter(({ q, i }) => quiz.answers[i] !== q.answer);
  const actions = qEl('div', 'qz-actions');
  if (missed.length) {
    const go = qEl('button', 'primary', 'Go over what I missed');
    go.onclick = () => {
      const list = missed.map(({ q, i }) => quiz.answers[i] === -1 ? `- "${q.q}" (I didn't know; the answer was "${q.options[q.answer]}")` : `- "${q.q}" (I picked "${q.options[quiz.answers[i]] ?? 'nothing'}", the answer was "${q.options[q.answer]}")`).join('\n');
      state.quizRun = null;
      setView('chat');
      askQuestion(`Help me understand the quiz questions I got wrong, so I don't make these mistakes again:\n${list}`, undefined, { depth: 'full' });
    };
    actions.appendChild(go);
  }
  const again = qEl('button', null, 'New quiz');
  again.onclick = () => startQuiz();
  const all = qEl('button', null, 'All quizzes');
  all.onclick = exitQuiz;
  actions.append(again, all);
  res.appendChild(actions);
  inner.appendChild(res);
  const troubleSlot = qEl('div');
  inner.appendChild(troubleSlot);
  renderTroubles(troubleSlot);

  // Review every question
  inner.appendChild(qEl('div', 'qz-section', 'Review'));
  quiz.questions.forEach((q, i) => {
    const item = qEl('details', 'qz-review' + (quiz.answers[i] === q.answer ? ' ok' : ' no'));
    const sum = qEl('summary');
    sum.append(qEl('span', 'mark', quiz.answers[i] === q.answer ? '✓' : quiz.answers[i] === -1 ? '?' : '✗'), qEl('span', 'qt', q.q));
    item.appendChild(sum);
    const body = qEl('div', 'qz-review-body');
    if (quiz.answers[i] === -1) body.appendChild(qEl('div', 'qz-picked idk', 'You chose I don’t know'));
    else if (quiz.answers[i] != null && quiz.answers[i] !== q.answer) body.appendChild(qEl('div', 'qz-picked', `You picked: ${q.options[quiz.answers[i]]}`));
    body.appendChild(qEl('div', 'qz-answer', `Answer: ${q.options[q.answer]}`));
    const ex = qEl('div', 'qz-review-expl');
    ex.innerHTML = toHtml(q.explanation || '');
    body.appendChild(ex);
    item.appendChild(body);
    inner.appendChild(item);
  });
}

document.addEventListener('keydown', (e) => {
  if (state.view !== 'quiz' || !state.quizRun || state.quizRun.loading || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
  const run = state.quizRun;
  const k = e.key.toLowerCase();
  const idx = 'abcdefgh'.indexOf(k) >= 0 && k.length === 1 ? 'abcdefgh'.indexOf(k) : '12345678'.indexOf(k);
  if ((e.key === '0' || e.key === '?') && run.choose && run.quiz.questions[run.i]) { e.preventDefault(); run.choose(-1); }
  else if (idx >= 0 && run.choose && run.quiz.questions[run.i] && idx < run.quiz.questions[run.i].options.length) { e.preventDefault(); run.choose(idx); }
  else if (e.key === 'Enter' && run.next) { e.preventDefault(); run.next(); }
  else if (e.key === 'Escape' && $('#search').classList.contains('hidden')) { e.preventDefault(); exitQuiz(); }
});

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
  const otherChat = data && data.chatId !== state.ctx.chatId; // e.g. ⌘N in the quick-ask bar started a new one
  if (data) { state.ctx.chats = data.chats; state.ctx.chatId = data.chatId; renderChatsBtn(); }
  if (data && (otherChat || data.history.length > state.history.length)) {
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
    t.querySelector('span').textContent = followOn() ? 'following your screen' : trackMode() === 'ask' ? 'checks your screen when you ask' : '“this slide” means this one';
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
// Slide tracking (Settings): 'ask' looks at the screen once per question, 'follow' watches it, 'off' does neither
const trackMode = () => state.settings?.slideTracking || 'ask';
const followOn = () => trackMode() === 'follow';

// Before a question: read the screen once and jump to that slide (switching lecture if needed).
// Returns a screenshot to send along when no slide matched clearly, otherwise null.
async function syncToScreen() {
  const hint = $('.hint-text');
  const before = hint.textContent;
  hint.textContent = 'Looking at your screen…';
  try {
    const r = await api.screenSync(state.ctxId);
    if (r?.error === 'permission') {
      showNotice('To check which slide you’re on, Margin needs Screen Recording permission: System Settings → Privacy & Security → Screen & System Audio Recording. Then quit and reopen Margin.');
      return null;
    }
    if (r?.n) {
      if (r.contextId !== state.ctxId) await openContext(r.contextId);
      if (state.ctxId === r.contextId) { state.slide = r.n; renderAttachments(); }
      return null;
    }
    return r?.image ? { ...r.image, screen: true } : null;
  } catch { return null; } finally { hint.textContent = before; }
}

async function setupSlides() {
  const isLecture = state.ctx?.kind === 'lecture';
  $('#slides-btn').classList.toggle('hidden', !isLecture);
  $('#slides-btn').classList.toggle('on', isLecture && state.slidesOpen);
  $('#slides-panel').classList.toggle('hidden', !isLecture || !state.slidesOpen);
  updateTuck(!isLecture || !state.slidesOpen ? 0 : $('#slides-panel').getBoundingClientRect().width);
  if (!isLecture) { deck.close(); api.stopFollow(); return; }
  if (followOn()) startFollowing(); else api.stopFollow();
  if (trackMode() === 'ask') api.screenPrepare(state.ctxId); // gets the course's slide text ready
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
      deck.render(n, canvas, 300).then(() => { deck.thumbs.set(n, canvas); if (n === state.slide) renderAttachments(); }).catch(() => {});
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
  renderStage();
}

// ---------- Resizable slides panel: list → grid → big slide + grid as it gets wider ----------
const SLIDES_MIN = 200;
// Leave the chat at least ~460px, whatever the left sidebar is doing
// The chat keeps at least CHAT_MIN. Past the point where the lecture list would squeeze it,
// the list tucks away (and comes back when the panel is narrowed again).
const CHAT_MIN = 400;
const SIDEBAR_W = 272;
const slidesMax = () => Math.max(SLIDES_MIN, Math.min(1400, window.innerWidth - CHAT_MIN));
function updateTuck(w) {
  const tuck = !document.body.classList.contains('focus') && !document.body.classList.contains('side-hidden') && w > window.innerWidth - SIDEBAR_W - CHAT_MIN;
  document.body.classList.toggle('side-tucked', tuck);
}
let stageN = null;
let stageTimer = null;
function slidesMode(w) { return w < 330 ? 'list' : w < 560 ? 'grid' : 'stage'; }
function gridColumns() {
  const list = $('#slides-list');
  return getComputedStyle(list).gridTemplateColumns.split(' ').filter(Boolean).length;
}
// Thumbnails glide to their new places when the grid gains or loses a column
function flipThumbs(change) {
  const thumbs = [...document.querySelectorAll('#slides-list .slide-thumb')];
  const list = $('#slides-list');
  const top = list.scrollTop, h = list.clientHeight;
  const visible = thumbs.filter((t) => t.offsetTop + t.offsetHeight > top - 200 && t.offsetTop < top + h + 200);
  const before = new Map(visible.map((t) => [t, t.getBoundingClientRect()]));
  change();
  for (const [t, r] of before) {
    const n = t.getBoundingClientRect();
    const dx = r.left - n.left, dy = r.top - n.top, sx = r.width / (n.width || 1);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01) continue;
    t.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${sx})`, transformOrigin: 'top left' }, { transform: 'none', transformOrigin: 'top left' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }
}
let lastCols = 0;
function applySlidesWidth(w, save) {
  const panel = $('#slides-panel');
  w = Math.round(Math.min(slidesMax(), Math.max(SLIDES_MIN, w)));
  const mode = slidesMode(w);
  const apply = () => { panel.style.width = `${w}px`; panel.dataset.mode = mode; updateTuck(panel.classList.contains('hidden') ? 0 : w); };
  const colsBefore = lastCols || gridColumns();
  apply();
  const cols = gridColumns();
  if (cols !== colsBefore && !panel.classList.contains('hidden')) {
    // undo, then redo inside FLIP so the move animates
    panel.style.width = `${Math.round(parseFloat(panel.dataset.prevW || w))}px`;
    panel.dataset.mode = slidesMode(parseFloat(panel.dataset.prevW || w));
    flipThumbs(apply);
  }
  lastCols = cols;
  panel.dataset.prevW = String(w);
  document.body.style.setProperty('--slides-w', `${w}px`);
  if (save) localStorage.setItem('slidesWidth', String(w));
  if (mode === 'stage' && (!document.body.classList.contains('resizing') || !$('#stage-canvas').width)) { clearTimeout(stageTimer); stageTimer = setTimeout(renderStage, 60); }
  return w;
}
async function renderStage() {
  const panel = $('#slides-panel');
  if (panel.dataset.mode !== 'stage' || panel.classList.contains('hidden') || !deck.count) return;
  const n = Math.min(deck.count, Math.max(1, state.slide || stageN || 1));
  stageN = n;
  $('#stage-label').textContent = `Slide ${n} of ${deck.count}`;
  const canvas = $('#stage-canvas');
  // Fit the slide inside the panel: never taller than ~60% of it, so the controls and some thumbnails stay in view
  const avail = $('#slides-stage').clientWidth;
  const maxH = Math.max(160, panel.clientHeight - 150); // leave room for the controls and a peek of the thumbnails
  const ratio = await deck.aspect(n);
  const width = Math.floor(Math.min(avail, maxH * ratio));
  canvas.style.width = `${width}px`;
  if (canvas._key === `${deck.id}|${n}|${width}`) return;
  canvas._key = `${deck.id}|${n}|${width}`;
  const slideChanged = canvas._n !== n;
  canvas._n = n;
  const off = document.createElement('canvas');
  await deck.render(n, off, width).catch(() => {});
  if (canvas._key !== `${deck.id}|${n}|${width}`) return;
  const frame = canvas.parentElement;
  if (slideChanged && canvas.width) {
    // keep a picture of the old slide on top and fade it out
    const ghost = document.createElement('img');
    ghost.className = 'stage-ghost';
    ghost.src = canvas.toDataURL();
    Object.assign(ghost.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${canvas.offsetWidth}px`, height: `${canvas.offsetHeight}px` });
    frame.appendChild(ghost);
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out' }).onfinish = () => ghost.remove();
  }
  canvas.width = off.width; canvas.height = off.height; canvas.style.aspectRatio = off.style.aspectRatio;
  canvas.getContext('2d').drawImage(off, 0, 0);
}
(() => {
  const handle = $('#slides-resizer');
  let startX = 0, startW = 0;
  const move = (e) => applySlidesWidth(startW + (startX - e.clientX));
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    applySlidesWidth($('#slides-panel').getBoundingClientRect().width, true);
  };
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startX = e.clientX;
    startW = $('#slides-panel').getBoundingClientRect().width;
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  handle.addEventListener('dblclick', () => {
    const w = $('#slides-panel').getBoundingClientRect().width;
    const panel = $('#slides-panel');
    panel.classList.add('animating');
    applySlidesWidth(w < 400 ? Math.min(640, slidesMax()) : 214, true);
    setTimeout(() => panel.classList.remove('animating'), 320);
  });
  applySlidesWidth(Number(localStorage.getItem('slidesWidth')) || 214);
  window.addEventListener('resize', () => { $('#stage-canvas')._key = null; }, true);
  window.addEventListener('resize', () => applySlidesWidth($('#slides-panel').getBoundingClientRect().width || Number(localStorage.getItem('slidesWidth')) || 214));
  $('#stage-prev').addEventListener('click', () => moveSlide(-1));
  $('#stage-next').addEventListener('click', () => moveSlide(1));
  $('#stage-open').addEventListener('click', () => stageN && openSlideViewer(stageN, null));
  $('#stage-canvas').addEventListener('click', () => stageN && openSlideViewer(stageN, null));
  $('#stage-arrow-prev').addEventListener('click', (e) => { e.stopPropagation(); moveSlide(-1); });
  $('#stage-arrow-next').addEventListener('click', (e) => { e.stopPropagation(); moveSlide(1); });
  $('#stage-ask').addEventListener('click', () => { if (stageN) { api.setSlide(state.ctxId, stageN); $('#question').focus(); } });
})();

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
  renderStage();
});

$('#slides-close').addEventListener('click', () => $('#slides-btn').click());
$('#slides-btn').addEventListener('click', () => {
  state.slidesOpen = !state.slidesOpen;
  localStorage.setItem('slidesOpen', state.slidesOpen ? '1' : '0');
  setupSlides();
  updateTuck(state.slidesOpen ? $('#slides-panel').getBoundingClientRect().width : 0);
});

function moveSlide(delta) {
  if (state.ctx?.kind !== 'lecture' || !deck.count) return;
  const from = state.slide || ($('#slides-panel').dataset.mode === 'stage' ? stageN : null);
  const n = Math.min(deck.count, Math.max(1, (from || (delta > 0 ? 0 : deck.count + 1)) + delta));
  api.setSlide(state.ctxId, n);
}

let viewerN = null;
let viewerGroup = null; // slides from "Show me where", shown as chips in the viewer
async function openSlideViewer(n, group) {
  viewerN = n;
  if (group !== undefined) viewerGroup = group && group.length > 1 ? group : null;
  const chips = $('#viewer-where');
  chips.innerHTML = '';
  if (viewerGroup) {
    chips.appendChild(Object.assign(document.createElement('span'), { className: 'vw-label', textContent: 'From slides' }));
    for (const m of viewerGroup) {
      const b = document.createElement('button');
      b.className = 'vw-chip' + (m === n ? ' on' : '');
      b.textContent = m;
      b.onclick = () => openSlideViewer(m);
      chips.appendChild(b);
    }
  }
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
$('#follow-toggle').addEventListener('change', async (e) => {
  await saveAndApply({ slideTracking: e.target.checked ? 'follow' : 'ask' });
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

// A new version was pulled in the background: offer to restart into it
function showUpdateReady(version) {
  if (!version) return;
  const n = $('#update-ready');
  n.querySelector('span').textContent = `Margin ${version} is ready.`;
  n.classList.remove('hidden');
}
api.onUpdateReady(({ version }) => showUpdateReady(version));
api.updateStatus().then(showUpdateReady).catch(() => {});
$('#update-ready button').addEventListener('click', () => api.restartForUpdate());

function autoGrow() {
  const t = $('#question');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 200) + 'px';
  updateSendState();
}
$('#question').addEventListener('input', autoGrow);
$('#question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); askFromComposer(); }
});
$('#composer').addEventListener('submit', (e) => { e.preventDefault(); askFromComposer(); });
function askFromComposer() {
  const q = $('#question').value;
  if (!q.trim() || state.activeRequest) return;
  const quote = state.quote;
  clearQuote();
  askQuestion(q, undefined, { quote, screen: !quote });
}
// The quick-ask bar found you on a slide of another lecture: follow it here too
api.onContextSwitch(({ contextId }) => { if (contextId !== state.ctxId && !state.activeRequest && !state.syncing) openContext(contextId); });
$('#stop').addEventListener('click', stop);
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#question').focus(); }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === '.') { e.preventDefault(); toggleFocus(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); toggleSidebar(); return; }
  if (e.key === 'Escape' && speaking) { stopSpeaking(); return; }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'Escape' && !$('#search').classList.contains('hidden')) { closeSearch(); return; }
  if (e.key === 'Escape' && !$('#sel-pop').classList.contains('hidden')) { hideSelPop(); return; }
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); moveSlide(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if (!$('#slide-viewer').classList.contains('hidden') && viewerN && !$('#slide-viewer .viewer-bar').classList.contains('image-only') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const d = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    const m = viewerN + d;
    if (m >= 1 && m <= deck.count) openSlideViewer(m);
    return;
  }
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
function paintMenuTheme() { document.querySelectorAll('#more-menu [data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === state.settings.theme)); }
$('#more-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  paintMenuTheme();
  const pill = $('#deep-pill');
  const deepItem = $('#menu-deep');
  deepItem.hidden = !state.ctx || pill.classList.contains('hidden') || !pill.classList.contains('todo');
  deepItem.textContent = state.ctx?.kind === 'scope' ? 'Read figures & handwriting for the rest' : 'Read figures & handwriting';
  $('#more-menu').classList.toggle('hidden');
});
document.addEventListener('click', () => $('#more-menu').classList.add('hidden'));
$('#more-menu').addEventListener('click', async (e) => {
  const t = e.target.closest?.('.menu-theme [data-theme]'); // (the page itself also carries data-theme)
  if (t) { e.stopPropagation(); await setTheme(t.dataset.theme); paintMenuTheme(); return; }
  const action = e.target.dataset.action;
  if (!action || !state.ctxId) return;
  if (action === 'reveal') api.revealLecture(state.ctxId);
  if (action === 'new') newChat();
  if (action === 'focus') toggleFocus();
  if (action === 'deep') $('#deep-pill').click();
  if (action === 'search') openSearch();
  if (action === 'clear') deleteChat(state.ctx?.chatId);
});

// ---------------------------------------------------------------------------
// Chats: several per lecture (⌘N starts a new one)
// ---------------------------------------------------------------------------
function toast(message) {
  showToast((t, close) => { t.textContent = message; setTimeout(close, 3500); });
}

function renderChatsBtn() {
  const btn = $('#chats-btn');
  if (!state.ctxId) return;
  const chats = state.ctx?.chats || [];
  const cur = chats.find((c) => c.id === state.ctx.chatId);
  btn.title = `${cur ? 'Chat: ' + cur.title : 'New chat'} · click for this lecture’s ${chats.length} chat${chats.length === 1 ? '' : 's'} · ⌘N for a new one`;
}

function noteChatActivity(question) {
  if (!state.ctx) return;
  const chats = state.ctx.chats || (state.ctx.chats = []);
  let cur = chats.find((c) => c.id === state.ctx.chatId);
  if (!cur) { cur = { id: state.ctx.chatId, title: question.length > 70 ? question.slice(0, 68) + '…' : question }; chats.unshift(cur); }
  cur.updated = Date.now();
  chats.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  renderChatsBtn();
}

function applyChat(data) {
  state.ctx = { ...state.ctx, history: data.history, chatId: data.chatId, chats: data.chats };
  state.history = data.history;
  clearQuote();
  renderThread();
  renderChatsBtn();
}

async function newChat() {
  if (!state.ctxId) return;
  if (state.activeRequest) await stop();
  if (!state.history.length) { $('#question').focus(); return; }
  try { applyChat(await api.newChat(state.ctxId)); } catch (e) { showNotice(cleanErr(e)); return; }
  $('#question').focus();
}

async function switchChat(chatId) {
  if (!state.ctxId || chatId === state.ctx?.chatId) return;
  if (state.activeRequest) await stop();
  try { applyChat(await api.openChat(state.ctxId, chatId)); } catch (e) { showNotice(cleanErr(e)); }
}

async function deleteChat(chatId) {
  if (!state.ctxId || !chatId) return;
  const chat = state.ctx.chats?.find((c) => c.id === chatId);
  if (!chat && chatId === state.ctx.chatId && !state.history.length) return;
  if (!confirm(`Delete the chat “${chat?.title || 'this chat'}”? This can’t be undone.`)) return;
  if (state.activeRequest && chatId === state.ctx.chatId) await stop();
  const data = await api.deleteChat(state.ctxId, chatId);
  if (!data.chats.length) {
    for (const c of state.library.courses) {
      if (c.scopeId === state.ctxId) c.scopeHasChat = false;
      for (const l of [...c.lectures, ...c.other]) if (l.id === state.ctxId) l.hasChat = false;
    }
    renderSidebar();
  }
  applyChat(data);
}

function relTime(ts) {
  if (!ts) return '';
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return days === 1 ? 'yesterday' : `${days} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

$('#chats-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!state.ctxId) return;
  if (state.view !== 'chat') { setView('chat'); return; } // first click switches to Chat, the next opens the list
  const menu = $('#chats-menu');
  if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
  menu.innerHTML = '';
  const nb = document.createElement('button');
  nb.className = 'chat-new';
  nb.innerHTML = '<span>+ New chat</span><span class="kbd">⌘N</span>';
  nb.onclick = () => { menu.classList.add('hidden'); newChat(); };
  menu.appendChild(nb);
  const chats = state.ctx?.chats || [];
  if (!chats.length) menu.appendChild(Object.assign(document.createElement('div'), { className: 'chat-empty', textContent: 'No chats yet for this lecture.' }));
  for (const c of chats) {
    const row = document.createElement('div');
    row.className = 'chat-row' + (c.id === state.ctx.chatId ? ' current' : '');
    const main = document.createElement('button');
    main.className = 'chat-open';
    main.innerHTML = '<span class="chat-title"></span><span class="chat-time"></span>';
    main.querySelector('.chat-title').textContent = c.title;
    main.querySelector('.chat-time').textContent = relTime(c.updated);
    main.onclick = () => { menu.classList.add('hidden'); switchChat(c.id); };
    const del = document.createElement('button');
    del.className = 'chat-del';
    del.textContent = '×';
    del.title = 'Delete this chat';
    del.onclick = (ev) => { ev.stopPropagation(); menu.classList.add('hidden'); deleteChat(c.id); };
    row.append(main, del);
    menu.appendChild(row);
  }
  const r = $('#chats-btn').getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.right = 'auto';
  menu.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - 392))}px`;
  menu.classList.remove('hidden');
});
document.addEventListener('click', (e) => { if (!e.target.closest?.('#chats-menu')) $('#chats-menu').classList.add('hidden'); });
document.addEventListener('click', (e) => { if (!e.target.closest?.('#followup-menu')) $('#followup-menu').classList.add('hidden'); });
$('#thread').addEventListener('scroll', () => $('#followup-menu').classList.add('hidden'));

// ---------------------------------------------------------------------------
// Show me where: open the slides an answer (or one lecture sentence) came from
// ---------------------------------------------------------------------------
async function ensureDeck() {
  if (state.ctx?.kind !== 'lecture') return false;
  if (deck.id === state.ctxId && deck.doc) return true;
  const id = state.ctxId;
  const bytes = await api.lecturePdf(id);
  if (!bytes || state.ctxId !== id) return false;
  await deck.load(id, bytes);
  return true;
}

async function showWhere(answerText) {
  const slides = await api.whereAnswer(state.ctxId, answerText).catch(() => []);
  if (!slides.length) { toast('Couldn’t match this answer to a particular slide.'); return; }
  if (!(await ensureDeck())) return;
  openSlideViewer(slides[0], slides);
}

$('#thread').addEventListener('click', async (e) => {
  const span = e.target.closest('.lecture-ctx .turn .a .src.lec');
  if (!span || e.target.closest('a, button')) return;
  if (!window.getSelection().isCollapsed) return; // selecting text, not clicking
  const n = await api.whereText(state.ctxId, span.textContent).catch(() => null);
  if (!n) { toast('Couldn’t find the slide for that sentence.'); return; }
  if (await ensureDeck()) openSlideViewer(n, null);
});

// ---------------------------------------------------------------------------
// Highlight to ask: select words in an answer
// ---------------------------------------------------------------------------
let selInfo = null;
function hideSelPop() { $('#sel-pop').classList.add('hidden'); selInfo = null; }

function setQuote(text) {
  state.quote = text;
  $('#quote-chip .qc-text').textContent = text.length > 220 ? text.slice(0, 218) + '…' : text;
  $('#quote-chip').classList.remove('hidden');
}
function clearQuote() {
  state.quote = null;
  $('#quote-chip').classList.add('hidden');
}
$('#quote-chip .qc-x').addEventListener('click', () => { clearQuote(); $('#question').focus(); });

function checkSelection() {
  const sel = window.getSelection();
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (sel.isCollapsed || text.length < 2 || !sel.rangeCount) return hideSelPop();
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const answerEl = node.closest('#thread .turn .a');
  if (!answerEl || node.closest('.cards-panel, .quiz')) return hideSelPop();
  const turnEl = answerEl.closest('.turn');
  selInfo = { text, turnEl, question: turnEl.dataset.question || '' };
  const pop = $('#sel-pop');
  pop.querySelector('[data-act="cards"]').hidden = !state.cardNote || isScope();
  pop.classList.remove('hidden');
  const r = range.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  pop.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2))}px`;
  pop.style.top = `${r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8}px`;
}
document.addEventListener('mouseup', (e) => { if (!e.target.closest?.('#sel-pop')) setTimeout(checkSelection, 0); });
document.addEventListener('keyup', (e) => { if (e.shiftKey) setTimeout(checkSelection, 0); });
$('#thread').addEventListener('scroll', hideSelPop);
$('#sel-pop').addEventListener('mousedown', (e) => e.preventDefault());
$('#sel-pop').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act || !selInfo) return;
  const { text, turnEl, question } = selInfo;
  hideSelPop();
  window.getSelection().removeAllRanges();
  if (act === 'ask') { setQuote(text); $('#question').focus(); }
  if (act === 'simpler') askQuestion('Explain this part more simply.', undefined, { quote: text });
  if (act === 'cards') openCardsPanel({ el: turnEl }, question, text);
});

// ---------------------------------------------------------------------------
// Search every chat and slide (⌘⇧F)
// ---------------------------------------------------------------------------
let searchTimer = null;
let searchItems = [];
let searchSel = 0;
function openSearch() {
  $('#search').classList.remove('hidden');
  const input = $('#search-input');
  input.focus();
  input.select();
  if (input.value.trim()) runSearch();
}
function closeSearch() { $('#search').classList.add('hidden'); }
$('#search').addEventListener('click', (e) => { if (e.target.id === 'search') closeSearch(); });
$('#search-input').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 160); });
$('#search-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!searchItems.length) return;
    searchSel = (searchSel + (e.key === 'ArrowDown' ? 1 : -1) + searchItems.length) % searchItems.length;
    paintSearchSel();
  }
  if (e.key === 'Enter' && searchItems[searchSel]) { e.preventDefault(); openSearchResult(searchItems[searchSel].r); }
});

function highlightTerms(el, text, terms) {
  el.textContent = '';
  if (!terms.length) { el.textContent = text; return; }
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  let last = 0;
  for (const m of text.matchAll(re)) {
    el.append(text.slice(last, m.index), Object.assign(document.createElement('mark'), { textContent: m[0] }));
    last = m.index + m[0].length;
  }
  el.append(text.slice(last));
}

async function runSearch() {
  const q = $('#search-input').value.trim();
  const box = $('#search-results');
  searchItems = [];
  searchSel = 0;
  if (q.length < 2) { box.innerHTML = ''; return; }
  const res = await api.search(q).catch(() => ({ chats: [], slides: [] }));
  if ($('#search-input').value.trim() !== q) return;
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
  box.innerHTML = '';
  if (!res.chats.length && !res.slides.length) { box.innerHTML = '<div class="search-empty">Nothing found.</div>'; return; }
  const section = (label, list, kind) => {
    if (!list.length) return;
    box.appendChild(Object.assign(document.createElement('div'), { className: 'search-section', textContent: label }));
    for (const r of list) {
      const b = document.createElement('button');
      b.className = 'search-item';
      const top = document.createElement('div');
      top.className = 'si-top';
      const where = `${r.number != null ? r.number + '. ' : ''}${r.title}`;
      top.textContent = kind === 'chat' ? `${where} · ${r.chatTitle}` : `${where} · slide ${r.n}`;
      const meta = document.createElement('span');
      meta.className = 'si-meta';
      meta.textContent = kind === 'chat' ? `${r.role === 'user' ? 'You asked' : 'Answer'}${r.ts ? ' · ' + relTime(r.ts) : ''}` : splitCourse(r.course).title;
      top.appendChild(meta);
      const snip = document.createElement('div');
      snip.className = 'si-snip';
      highlightTerms(snip, r.snippet, terms);
      b.append(top, snip);
      const idx = searchItems.length;
      b.onmouseenter = () => { searchSel = idx; paintSearchSel(); };
      b.onclick = () => openSearchResult({ ...r, kind });
      searchItems.push({ el: b, r: { ...r, kind } });
      box.appendChild(b);
    }
  };
  section('Chats', res.chats, 'chat');
  section('Slides', res.slides, 'slide');
  paintSearchSel();
}
function paintSearchSel() {
  searchItems.forEach((it, i) => it.el.classList.toggle('sel', i === searchSel));
  searchItems[searchSel]?.el.scrollIntoView({ block: 'nearest' });
}

async function openSearchResult(r) {
  closeSearch();
  if (state.ctxId !== r.contextId) await openContext(r.contextId);
  if (state.ctxId !== r.contextId) return;
  if (r.kind === 'slide') { if (await ensureDeck()) openSlideViewer(r.n, null); return; }
  if (state.ctx.chatId !== r.chatId) await switchChat(r.chatId);
  const el = document.querySelector(`#thread .turn[data-msg="${r.index}"], #thread .turn[data-amsg="${r.index}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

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
  $('#set-pause').checked = s.pauseLecture !== false;
  $('#set-hidden').checked = !!s.startHidden;
  $('#set-hotkey').textContent = prettyKey(s.hotkey);
  $('#set-hotkey-off').classList.toggle('hidden', s.hotkey === 'off');
  document.querySelectorAll('#set-style button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.answerStyle));
  document.querySelectorAll('#set-tracking button').forEach((b) => b.classList.toggle('on', b.dataset.value === (s.slideTracking || 'ask')));
  $('#tracking-help').textContent = {
    off: 'Margin only uses the slide you pick in the slides panel.',
    ask: 'Each time you ask, Margin reads your screen once (on this Mac) and jumps to the slide you’re on, even in another lecture. If it can’t tell, it sends Claude a screenshot instead.',
    follow: 'Margin keeps watching your screen every few seconds and follows along. Uses more battery.',
  }[s.slideTracking || 'ask'];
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
$('#set-pause').addEventListener('change', (e) => saveAndApply({ pauseLecture: e.target.checked }));
$('#set-hidden').addEventListener('change', (e) => saveAndApply({ startHidden: e.target.checked }));
$('#set-style').addEventListener('click', (e) => { if (e.target.dataset.value) saveAndApply({ answerStyle: e.target.dataset.value }); });
$('#set-tracking').addEventListener('click', async (e) => {
  if (!e.target.dataset.value) return;
  await saveAndApply({ slideTracking: e.target.dataset.value });
  if (state.ctx?.kind === 'lecture') setupSlides(); // start or stop watching right away
  renderAttachments();
});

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
