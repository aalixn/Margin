// The floating quick-ask bar. Questions go into the same conversation as the main window.
import { StreamRenderer } from './render.js';

const api = window.margin;
const $ = (s) => document.querySelector(s);
let ctx = null;
let active = null; // { id, renderer }

function fit() {
  const h = $('#panel').getBoundingClientRect().height;
  api.quickResize(Math.ceil(h) + 2);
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
  $('#qctx').textContent = ctx ? ctx.label : 'No lecture open';
  $('#qin').placeholder = ctx ? 'Ask a question…' : 'Open a lecture in Margin first';
  $('#qin').disabled = !ctx;
}

api.onQuickShown(async () => {
  await Promise.all([applySettings(), refreshContext()]);
  $('#qin').focus();
  $('#qin').select();
  fit();
});

async function ask(question) {
  question = question.trim();
  if (!question || !ctx || active) return;
  $('#qbody').classList.remove('hidden');
  $('#qq').textContent = question;
  $('#qans').innerHTML = '<div class="thinking"><i></i><i></i><i></i></div>';
  $('#qstatus').textContent = 'Thinking…';
  $('#qin').value = '';
  const requestId = crypto.randomUUID();
  const renderer = new StreamRenderer($('#qans'));
  active = { id: requestId, renderer, started: false };
  try {
    await api.ask({ requestId, contextId: ctx.id, question });
  } catch (e) {
    $('#qans').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    active = null;
  }
}

api.onDelta(({ requestId, text }) => {
  if (active?.id !== requestId) return;
  if (!active.started) { active.started = true; $('#qans').innerHTML = ''; $('#qstatus').textContent = ''; }
  active.renderer.push(text);
  const body = $('#qbody');
  body.scrollTop = body.scrollHeight;
});
api.onDone(({ requestId }) => {
  if (active?.id !== requestId) return;
  active = null;
  $('#qstatus').textContent = 'Saved to this lecture’s conversation';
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
    if (active) api.stop(active.id);
    else api.quickHide();
  }
});
$('#qctx').addEventListener('click', () => api.quickOpenMain());
$('#qopen').addEventListener('click', () => api.quickOpenMain());

applySettings();
refreshContext();
