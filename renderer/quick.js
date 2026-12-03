// The floating quick-ask bar. Questions go into the same conversation as the main window.
import { StreamRenderer } from './render.js';
import { openCardsPanel } from './cards-editor.js';

const api = window.margin;
const $ = (s) => document.querySelector(s);
let ctx = null;
let active = null; // { id, renderer }
let attachments = [];
let last = null; // { question, answer, contextId } of the answer on show, for card drafts
let cardNote = null;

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
  ctx = await api.quickContext();
  $('#qctx').textContent = ctx ? ctx.label + (ctx.slide ? ` · slide ${ctx.slide}` : '') : 'No lecture open';
  $('#qin').placeholder = ctx ? 'Ask a question…' : 'Open a lecture in Margin first';
  $('#qin').disabled = !ctx;
  cardNote = ctx ? await api.cardNote(ctx.id).catch(() => null) : null;
  showCardsBtn();
}

// ---------- Card drafts for the answer on show (same editor as the main window) ----------
function showCardsBtn() {
  $('#qcards').classList.toggle('hidden', !(cardNote && last?.answer && !active && last.contextId === ctx?.id));
  if (cardNote) $('#qcards').title = `Make Anki Papers cards for “${cardNote.name}”`;
}
function openCards() {
  if (!last?.answer || !cardNote) return;
  const host = $('#qcards-host');
  host.innerHTML = '';
  host.classList.remove('hidden');
  document.body.classList.add('q-cards');
  openCardsPanel({ el: host }, {
    api, contextId: last.contextId, question: last.question, answer: last.answer, noteName: cardNote.name,
    cleanErr: (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
    onClose: closeCards,
  });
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

api.onQuickShown(async () => {
  await Promise.all([applySettings(), refreshContext()]);
  $('#qin').focus();
  $('#qin').select();
  fit();
});

async function ask(question) {
  question = question.trim();
  if (!question || !ctx || active) return;
  if (document.body.classList.contains('q-cards')) closeOpenCards();
  last = { question, answer: '', contextId: null };
  showCardsBtn();
  $('#qbody').classList.remove('hidden');
  $('#qq').textContent = question;
  const imgs = attachments.slice();
  attachments = [];
  renderAttach();
  $('#qimgs').innerHTML = '';
  for (const a of imgs) { const im = document.createElement('img'); im.src = a.thumb; $('#qimgs').appendChild(im); }
  $('#qans').innerHTML = '<div class="thinking"><i></i><i></i><i></i></div>';
  $('#qin').value = '';
  const requestId = crypto.randomUUID();
  const renderer = new StreamRenderer($('#qans'));
  active = { id: requestId, renderer, started: false };
  // Read the screen once to find the slide you're on (Settings → Which slide you're on: When I ask)
  let screenShot = false;
  const s = await api.getSettings();
  if ((s.slideTracking || 'ask') === 'ask') {
    $('#qstatus').textContent = 'Looking at your screen…';
    active.syncing = true;
    const r = await api.screenSync(ctx.id).catch(() => null);
    if (active) active.syncing = false;
    if (r?.n) await refreshContext();
    else if (r?.image) { imgs.unshift(r.image); screenShot = true; }
  }
  if (active?.id !== requestId) return; // stopped meanwhile
  last.contextId = ctx.id;
  $('#qstatus').textContent = 'Thinking…';
  try {
    await api.ask({ requestId, contextId: ctx.id, question, images: imgs, screenShot });
  } catch (e) {
    $('#qans').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    active = null;
  }
}

api.onDelta(({ requestId, text }) => {
  if (active?.id !== requestId) return;
  if (!active.started) { active.started = true; $('#qans').innerHTML = ''; $('#qstatus').textContent = ''; }
  active.renderer.push(text);
  if (last) last.answer += text;
});
api.onDone(({ requestId }) => {
  if (active?.id !== requestId) return;
  active = null;
  $('#qstatus').textContent = 'Saved to this lecture’s conversation';
  showCardsBtn();
});
api.onError(({ requestId, message }) => {
  if (active?.id !== requestId) return;
  active = null;
  $('#qans').textContent = message;
  $('#qstatus').textContent = '';
});

$('#qin').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ask($('#qin').value); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (document.body.classList.contains('q-cards')) { e.preventDefault(); closeOpenCards(); return; }
    if (active?.syncing) { active = null; $('#qstatus').textContent = ''; $('#qans').textContent = 'Stopped.'; }
    else if (active) api.stop(active.id);
    else api.quickHide();
  }
});
$('#qctx').addEventListener('click', () => api.quickOpenMain());
$('#qshot').addEventListener('click', async () => {
  try {
    const img = await api.captureRegion();
    if (img) { attachments.push(img); renderAttach(); }
  } catch (e) { $('#qstatus').textContent = String(e.message || e); }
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
api.onSlideChanged(() => refreshContext());
$('#qopen').addEventListener('click', () => api.quickOpenMain());

applySettings();
refreshContext();
