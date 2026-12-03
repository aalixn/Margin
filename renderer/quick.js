// The floating quick-ask bar. Questions go into the same conversation as the main window.
// Earlier answers of the lecture's chat are one flip away (‹ › or ← → in an empty box).
import { StreamRenderer } from './render.js';

const api = window.margin;
const $ = (s) => document.querySelector(s);
const FOLLOW_UPS = [
  ['Simpler', 'Explain that again more simply, as if I’m new to this topic.'],
  ['Go deeper', 'Go deeper on that: more detail on the mechanism, and how it connects to the rest of the lecture.', 'full'],
  ['Example', 'Give me a concrete example of that.'],
];
let ctx = null;
let active = null; // the question being answered: { id, renderer, started, syncing }
let attachments = [];
let cardNote = null;
let pages = []; // this lecture's questions and answers: { q, a, ts, contextId, images }
let idx = -1;   // the one on show
let holdFit = false;
const page = () => pages[idx];
const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function renderAttach() {
  const box = $('#qattach');
  box.innerHTML = '';
  attachments.forEach((a, i) => {
    const el = document.createElement('div');
    el.className = 'attach';
    el.innerHTML = '<img><button class="x">×</button>';
    el.querySelector('img').src = a.thumb;
    el.querySelector('.x').onclick = () => { attachments.splice(i, 1); renderAttach(); };
    box.appendChild(el);
  });
  box.classList.toggle('hidden', !attachments.length);
}

function fit() {
  if (holdFit) return;
  const h = $('#panel').getBoundingClientRect().height;
  api.quickResize(Math.ceil(h) + 2, document.body.classList.contains('q-cards'));
}
new ResizeObserver(fit).observe($('#panel'));

async function applySettings() {
  const s = await api.getSettings();
  document.body.dataset.font = s.font;
  document.body.dataset.size = s.textSize;
  document.body.classList.toggle('no-colours', !s.colours);
}

async function refreshContext() {
  const prev = ctx?.id;
  ctx = await api.quickContext();
  $('#qctx').textContent = ctx ? ctx.label + (ctx.slide ? ` · slide ${ctx.slide}` : '') : 'No lecture open';
  $('#qin').disabled = !ctx;
  if (ctx?.id !== prev || !pages.length) await loadPages();
  cardNote = ctx ? await api.cardNote(ctx.id).catch(() => null) : null;
  renderFoot();
}

// The lecture's chat, oldest first; keeps the answer on show if it's still there
async function loadPages() {
  if (active) return;
  const list = ctx ? await api.quickHistory(ctx.id).catch(() => []) : [];
  pages = list.map((p) => ({ ...p, contextId: ctx.id }));
  if (!pages.length) { idx = -1; $('#qbody').classList.add('hidden'); return; }
  idx = pages.length - 1;
  if (!$('#qbody').classList.contains('hidden')) renderPage();
}

// ---------- Showing one question and its answer ----------
function renderPage() {
  const p = page();
  if (!p) return;
  $('#qbody').classList.remove('hidden');
  $('#qq').textContent = p.q;
  if (p.ts && idx < pages.length - 1) {
    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = ' · ' + new Date(p.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('#qq').appendChild(when);
  }
  $('#qimgs').innerHTML = '';
  for (const src of p.images || []) { const im = document.createElement('img'); im.src = src; $('#qimgs').appendChild(im); }
  new StreamRenderer($('#qans')).setFull(p.a);
  renderFoot();
}

function renderFoot() {
  const p = page();
  $('#qin').placeholder = !ctx ? 'Open a lecture in Margin first' : pages.length ? 'Ask a follow-up…   ⌘N new' : 'Ask a question…';
  const latest = idx === pages.length - 1;
  // Follow-ups only under the newest finished answer
  const fu = $('#qfu');
  fu.innerHTML = '';
  if (p && latest && !active && p.a) {
    for (const [label, text, depth] of FOLLOW_UPS) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => ask(text, { depth, followUp: true });
      fu.appendChild(b);
    }
  }
  fu.classList.toggle('hidden', !fu.children.length || !!$('#qstatus').textContent);
  // ‹ 3 of 5 ›
  const pager = $('#qpager');
  pager.classList.toggle('hidden', pages.length < 2 || !!active);
  $('#qpos').textContent = `${idx + 1} of ${pages.length}`;
  $('#qprev').disabled = idx <= 0;
  $('#qnext').disabled = latest;
  $('#qhist').classList.toggle('hidden', !pages.length || !$('#qbody').classList.contains('hidden'));
  $('#qcards').classList.toggle('hidden', !(cardNote && p?.a && !active && p.contextId === ctx?.id));
  if (cardNote) $('#qcards').title = `Make Anki Papers cards for “${cardNote.name}”`;
}

// Slides the answer out one way and the next one in from the other, while the bar eases to its new height.
// Transform and opacity only, plus one height animation, so it stays smooth and cheap.
let flipping = false;
async function flipTo(i) {
  if (flipping || active || i < 0 || i >= pages.length || i === idx) return;
  if (document.body.classList.contains('q-cards')) closeOpenCards();
  const body = $('#qbody');
  if (body.classList.contains('hidden')) { idx = i; renderPage(); return; }
  flipping = true;
  const dir = i > idx ? 1 : -1;
  const content = $('#qcontent');
  const h0 = body.offsetHeight;
  await content.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-dir * 22}px)` }], { duration: 110, easing: 'ease-in', fill: 'forwards' }).finished;
  holdFit = true;
  idx = i;
  renderPage();
  body.scrollTop = 0;
  const h1 = body.offsetHeight;
  const panelH = $('#panel').getBoundingClientRect().height;
  if (h1 > h0) api.quickResize(Math.ceil(panelH) + 2, false); // grow the window first, shrink it after
  const ease = 'cubic-bezier(.2,.8,.2,1)';
  const grow = body.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 220, easing: ease });
  const slide = content.animate([{ opacity: 0, transform: `translateX(${dir * 22}px)` }, { opacity: 1, transform: 'none' }], { duration: 220, easing: ease, fill: 'forwards' });
  await Promise.all([grow.finished, slide.finished]);
  slide.cancel();
  content.getAnimations().forEach((a) => a.cancel());
  holdFit = false;
  flipping = false;
  fit();
}
$('#qprev').addEventListener('click', () => flipTo(idx - 1));
$('#qnext').addEventListener('click', () => flipTo(idx + 1));
$('#qhist').addEventListener('click', () => { idx = pages.length - 1; renderPage(); $('#qin').focus(); });

// ---------- Card drafts for the answer on show (same editor as the main window) ----------
async function openCards() {
  const p = page();
  if (!p?.a || !cardNote) return;
  const { openCardsPanel } = await import('./cards-editor.js'); // not in the public download
  const host = $('#qcards-host');
  host.innerHTML = '';
  host.classList.remove('hidden');
  document.body.classList.add('q-cards');
  openCardsPanel({ el: host }, { api, contextId: p.contextId, question: p.q, answer: p.a, noteName: cardNote.name, cleanErr, onClose: closeCards });
  fit();
}
function closeCards() {
  document.body.classList.remove('q-cards');
  const host = $('#qcards-host');
  host.classList.add('hidden');
  host.innerHTML = '';
  fit();
  $('#qin').focus();
}
const closeOpenCards = () => { const p = $('#qcards-host .cards-panel'); if (p?.close) p.close(); else closeCards(); };
$('#qcards').addEventListener('click', openCards);
document.documentElement.style.setProperty('--qmax', Math.round(screen.availHeight * 0.85) + 'px');
new ResizeObserver(fit).observe($('#qcards-host'));

// ---------- "Media paused" while the bar is open ----------
api.onQuickPaused(({ apps }) => {
  const chip = $('#qpause');
  chip.classList.toggle('hidden', !apps?.length);
  if (apps?.length) chip.title = `Paused in ${apps.join(' and ')}. It plays again when you close the bar.`;
});

api.onQuickShown(async () => {
  $('#qpause').classList.add('hidden');
  await Promise.all([applySettings(), refreshContext()]);
  $('#qin').focus();
  $('#qin').select();
  fit();
});

// ---------- Asking ----------
async function ask(question, { depth, followUp } = {}) {
  question = question.trim();
  if (!question || !ctx || active || flipping) return;
  if (document.body.classList.contains('q-cards')) closeOpenCards();
  const imgs = attachments.slice();
  attachments = [];
  renderAttach();
  $('#qin').value = '';
  const requestId = crypto.randomUUID();
  active = { id: requestId, started: false };
  const status = (t) => { $('#qstatus').textContent = t; renderFoot(); };
  // Read the screen once to find the slide you're on (Settings → Which slide you're on: When I ask)
  let screenShot = false;
  const s = await api.getSettings();
  if (!followUp && (s.slideTracking || 'ask') === 'ask') {
    status('Looking at your screen…');
    active.syncing = true;
    const r = await api.screenSync(ctx.id).catch(() => null);
    if (active) active.syncing = false;
    if (r?.n) { active.pending = true; await refreshContext(); active.pending = false; }
    else if (r?.image) { imgs.unshift(r.image); screenShot = true; }
  }
  if (active?.id !== requestId) return; // stopped meanwhile
  if (pages[0] && pages[0].contextId !== ctx.id) pages = (await api.quickHistory(ctx.id).catch(() => [])).map((p) => ({ ...p, contextId: ctx.id }));
  if (active?.id !== requestId) return;
  pages.push({ q: question, a: '', ts: Date.now(), contextId: ctx.id, images: imgs.map((i) => i.thumb).filter(Boolean) });
  idx = pages.length - 1;
  renderPage();
  $('#qans').innerHTML = '<div class="thinking"><i></i><i></i><i></i></div>';
  active.renderer = new StreamRenderer($('#qans'));
  status('Thinking…');
  try {
    await api.ask({ requestId, contextId: ctx.id, question, images: imgs, screenShot, depth });
  } catch (e) {
    $('#qans').textContent = cleanErr(e);
    active = null;
    status('');
  }
}

api.onDelta(({ requestId, text }) => {
  if (active?.id !== requestId || !active.renderer) return;
  if (!active.started) { active.started = true; $('#qans').innerHTML = ''; $('#qstatus').textContent = ''; }
  active.renderer.push(text);
  pages[pages.length - 1].a += text;
});
api.onDone(({ requestId }) => {
  if (active?.id !== requestId) return;
  active = null;
  $('#qstatus').textContent = '';
  if (!pages[pages.length - 1]?.a) pages.pop(); // stopped before any answer
  idx = pages.length - 1;
  renderFoot();
});
api.onError(({ requestId, message }) => {
  if (active?.id !== requestId) return;
  active = null;
  $('#qans').textContent = message;
  pages.pop();
  idx = pages.length - 1;
  $('#qstatus').textContent = '';
  renderFoot();
});

$('#qin').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ask($('#qin').value); return; }
  // ← → flip through earlier answers while the box is empty
  if (!$('#qin').value && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.altKey) {
    e.preventDefault();
    if ($('#qbody').classList.contains('hidden')) { if (pages.length) { idx = pages.length - 1; renderPage(); } return; }
    flipTo(idx + (e.key === 'ArrowLeft' ? -1 : 1));
  }
});
// ⌘N: a new conversation (follow-ups otherwise continue the current one, with what was said before)
async function newConversation() {
  if (!ctx || active || flipping) return;
  if (document.body.classList.contains('q-cards')) closeOpenCards();
  await api.newChat(ctx.id).catch(() => {});
  pages = [];
  idx = -1;
  $('#qbody').classList.add('hidden');
  $('#qin').value = '';
  renderFoot();
  $('#qin').focus();
}
document.addEventListener('keydown', (e) => {
  if (e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newConversation(); return; }
  if (e.key === 'Escape') {
    if (document.body.classList.contains('q-cards')) { e.preventDefault(); closeOpenCards(); return; }
    if (active?.syncing) { active = null; $('#qstatus').textContent = ''; renderFoot(); }
    else if (active) api.stop(active.id);
    else api.quickHide();
  }
});
$('#qctx').addEventListener('click', () => api.quickOpenMain());
$('#qshot').addEventListener('click', async () => {
  try {
    const img = await api.captureRegion();
    if (img) { attachments.push(img); renderAttach(); }
  } catch (e) { $('#qstatus').textContent = cleanErr(e); }
  $('#qin').focus();
});
$('#qmic').addEventListener('click', async () => { $('#qin').focus(); await api.startDictation(); });
$('#qin').addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  for (const f of files) {
    const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
    const img = await api.prepareImage(url);
    if (img) attachments.push(img);
  }
  renderAttach();
});
api.onSlideChanged(() => { if (!active) refreshContext(); });
$('#qopen').addEventListener('click', () => api.quickOpenMain());

applySettings();
refreshContext();
