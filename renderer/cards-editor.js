// Card drafts from an answer (personal edition): each card is its own tile you can edit, with its type,
// its blanks highlighted, an optional "why" line and slide picture, a section, and its own Add button.
import DOMPurify from '../node_modules/dompurify/dist/purify.es.mjs';

const FORMAT_TAGS = ['b', 'i', 'u', 'sub', 'sup'];
const NEW_SECTION_LABEL = 'New section: “Added from Margin”';
const TYPES = [['basic', 'Basic'], ['reversible', 'Reversible'], ['cloze', 'Cloze']];
const LABELS = { basic: ['Question', 'Answer'], reversible: ['Term', 'Definition'] };
const isMac = navigator.platform.toLowerCase().includes('mac');
const KEY_SEP = isMac ? '⌘⇧C' : 'Ctrl+Shift+C';
const KEY_LINK = isMac ? '⌘⌥⇧C' : 'Ctrl+Alt+Shift+C';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const clean = (html) => DOMPurify.sanitize(String(html || ''), { ALLOWED_TAGS: FORMAT_TAGS, ALLOWED_ATTR: [] });

// ---------- cloze text <-> editor ----------
function clozeToHtml(text) {
  let max = 0;
  for (const m of String(text).matchAll(/\{\{c(\d+)::/g)) max = Math.max(max, +m[1]);
  let out = '';
  let last = 0;
  for (const m of String(text).matchAll(/\{\{(?:c(\d+)::)?([\s\S]*?)(?:::([^}]*))?\}\}/g)) {
    out += clean(text.slice(last, m.index));
    const n = m[1] ? +m[1] : ++max;
    const hint = m[3] ? ` data-hint="${m[3].replace(/"/g, '&quot;')}" title="Hint: ${m[3].replace(/"/g, '&quot;')}"` : '';
    out += `<mark class="blank" data-c="${n}"${hint}>${clean(m[2])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + clean(String(text).slice(last));
}

// Editor DOM → AnkiPapers text. ">" and "<" in typed text are escaped so they can never form >> or <>.
function serialize(node, inBlank = false) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      out += n.textContent.replace(/ /g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\{\{|\}\}/g, '');
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      const tag = n.tagName.toLowerCase();
      if (tag === 'mark' && n.classList.contains('blank') && !inBlank) {
        const inner = serialize(n, true).trim();
        if (inner) out += `{{c${n.dataset.c || 1}::${inner}${n.dataset.hint ? '::' + n.dataset.hint : ''}}}`;
      } else if (tag === 'br') out += ' ';
      else if (tag === 'strong' || tag === 'b') out += `<b>${serialize(n, inBlank)}</b>`;
      else if (tag === 'em' || tag === 'i') out += `<i>${serialize(n, inBlank)}</i>`;
      else if (['u', 'sub', 'sup'].includes(tag)) out += `<${tag}>${serialize(n, inBlank)}</${tag}>`;
      else out += serialize(n, inBlank) + (tag === 'div' || tag === 'p' ? ' ' : '');
    }
  }
  return out.replace(/\s+/g, ' ');
}

const textOf = (ed) => ed.textContent.replace(/ /g, ' ').trim();

// ---------- blanks ----------
function blankAt(node, editor) {
  for (let n = node; n && n !== editor; n = n.parentNode) if (n.nodeType === 1 && n.matches('mark.blank')) return n;
  return null;
}
function unwrap(mark) {
  const p = mark.parentNode;
  while (mark.firstChild) p.insertBefore(mark.firstChild, mark);
  p.removeChild(mark);
  p.normalize();
}
function toggleBlank(editor, linked) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !editor.contains(sel.anchorNode)) return false;
  const existing = blankAt(sel.anchorNode, editor) || blankAt(sel.focusNode, editor);
  if (existing) { unwrap(existing); return true; }
  const range = sel.getRangeAt(0);
  if (range.collapsed) return false;
  const marks = [...editor.querySelectorAll('mark.blank')].map((m) => +m.dataset.c || 1);
  const max = marks.length ? Math.max(...marks) : 0;
  const n = linked ? (editor._lastBlank || max || 1) : max + 1;
  const frag = range.extractContents();
  frag.querySelectorAll('mark.blank').forEach(unwrap);
  const mark = document.createElement('mark');
  mark.className = 'blank';
  mark.dataset.c = String(n);
  mark.appendChild(frag);
  // keep spaces at the edges of the selection outside the blank
  const lead = mark.textContent.match(/^\s+/)?.[0] || '';
  const trail = mark.textContent.match(/\s+$/)?.[0] || '';
  if (lead && mark.firstChild?.nodeType === 3) mark.firstChild.textContent = mark.firstChild.textContent.replace(/^\s+/, '');
  if (trail && mark.lastChild?.nodeType === 3) mark.lastChild.textContent = mark.lastChild.textContent.replace(/\s+$/, '');
  range.insertNode(mark);
  if (lead) mark.before(document.createTextNode(' '));
  if (trail) mark.after(document.createTextNode(' '));
  editor._lastBlank = n;
  sel.removeAllRanges();
  const r = document.createRange(); r.setStartAfter(mark); r.collapse(true); sel.addRange(r);
  return true;
}

// ---------- the panel ----------
export function openCardsPanel(turn, { api, contextId, question, answer, noteName, cleanErr, onAdded, onClose }) {
  if (turn.el.querySelector('.cards-panel')) return;
  const panel = el('div', 'cards-panel');
  const head = el('div', 'cp-head');
  const title = el('span', 'cp-title', 'Cards for ');
  title.appendChild(el('b', null, noteName || 'this lecture'));
  const status = el('span', 'cp-status');
  status.innerHTML = '<span class="thinking"><i></i><i></i><i></i></span> Writing cards…';
  head.append(title, status);
  const list = el('div', 'cp-list');
  const foot = el('div', 'cp-foot');
  foot.hidden = true;
  const newBtn = el('button', 'cp-new', '+ New card');
  const count = el('span', 'cp-count');
  const closeBtn = el('button', 'cp-close', 'Close');
  const addAll = el('button', 'cp-addall primary', 'Add all');
  foot.append(newBtn, el('span', 'sep'), count, closeBtn, addAll);
  panel.append(head, list, foot);
  turn.el.appendChild(panel);
  requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));

  const requestId = crypto.randomUUID();
  let loading = true;
  let sections = [];
  let images = {};
  const cards = [];

  const close = () => { panel.remove(); onClose?.(); };
  panel.close = close;
  closeBtn.onclick = close;
  const cancel = el('button', 'cp-cancel', 'Cancel');
  cancel.onclick = () => { if (loading) api.stop(requestId); close(); };
  head.appendChild(cancel);

  const ready = (c) => (c.type === 'cloze' ? [...c.ed.querySelectorAll('mark.blank')].some((m) => m.textContent.trim()) : textOf(c.front) && textOf(c.back));
  const refresh = () => {
    const drafts = cards.filter((c) => c.state !== 'added');
    const n = drafts.filter(ready).length;
    count.textContent = drafts.length ? `${n} of ${drafts.length} ready` : 'All added';
    addAll.disabled = !n;
    addAll.textContent = n > 1 ? `Add all ${n}` : 'Add all';
    for (const c of cards) if (c.addBtn && c.state === 'draft') c.addBtn.disabled = !ready(c);
  };

  function blockOf(c) {
    let line;
    if (c.type === 'cloze') line = serialize(c.ed).trim();
    else line = `${serialize(c.front).trim()} ${c.type === 'basic' ? '>>' : '<>'} ${serialize(c.back).trim()}`;
    if (c.nh) line += ' [[NH]]';
    const lines = [line];
    const why = serialize(c.why).trim();
    if (why) lines.push(`    && ${why}`);
    if (c.image && images[c.image]) lines.push(`    ![card-only](slides/${c.image})`);
    return lines.join('\n');
  }

  async function add(targets) {
    targets = targets.filter((c) => c.state === 'draft' && ready(c));
    if (!targets.length) return;
    for (const c of targets) setState(c, 'adding');
    try {
      const r = await api.addCards({ contextId, items: targets.map((c) => ({ section: c.section, block: blockOf(c) })) });
      r.results.forEach((res, i) => {
        const c = targets[i];
        if (res.ok) { c.addedText = res.queued ? 'Queued: it will be added when Anki opens' : `✓ Added · ${res.section}`; setState(c, 'added'); onAdded?.(1); }
        else { setState(c, 'draft'); c.err.textContent = res.error; }
      });
    } catch (e) {
      for (const c of targets) { setState(c, 'draft'); c.err.textContent = cleanErr(e); }
    }
    refresh();
  }
  addAll.onclick = () => add(cards);

  function setState(c, s) {
    c.state = s;
    c.tile.classList.toggle('added', s === 'added');
    c.tile.classList.toggle('adding', s === 'adding');
    c.tile.querySelectorAll('[contenteditable]').forEach((e) => (e.contentEditable = s === 'draft' ? 'true' : 'false'));
    c.tile.querySelectorAll('.cp-types button, .cp-tools button, .cp-x, select, .cp-nh, .cp-img button, .cp-addpic').forEach((b) => (b.disabled = s !== 'draft'));
    if (c.addBtn) { c.addBtn.textContent = s === 'adding' ? 'Adding…' : 'Add'; c.addBtn.hidden = s === 'added'; }
    c.done.textContent = s === 'added' ? c.addedText : '';
    c.err.textContent = '';
  }

  function editor(cls, html, placeholder) {
    const ed = el('div', 'cp-edit ' + cls);
    ed.contentEditable = 'true';
    ed.spellcheck = true;
    ed.dataset.placeholder = placeholder || '';
    ed.innerHTML = html || '';
    ed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); } });
    ed.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' ')); });
    ed.addEventListener('input', refresh);
    return ed;
  }

  function renderBody(c) {
    c.body.innerHTML = '';
    c.tile.dataset.type = c.type;
    c.typeBtns.forEach((b) => b.classList.toggle('on', b.dataset.t === c.type));
    if (c.type === 'cloze') {
      c.ed = editor('cloze', clozeToHtml(c.text), 'Type a sentence, then select words to make blanks');
      c.ed.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyC') { e.preventDefault(); if (toggleBlank(c.ed, e.altKey)) refresh(); }
      });
      c.ed.addEventListener('mousedown', (e) => { const m = e.target.closest?.('mark.blank'); if (m) c.ed._lastBlank = +m.dataset.c; });
      const tools = el('div', 'cp-tools');
      const sep = el('button', 'cp-mk', 'Make blank');
      sep.title = `Select words, then click (${KEY_SEP}). Each blank becomes its own card.`;
      const link = el('button', 'cp-mk', 'Linked blank');
      link.title = `Select words, then click (${KEY_LINK}). Linked blanks are tested together on one card.`;
      const keys = el('span', 'cp-keys', `${KEY_SEP} blank · ${KEY_LINK} linked · put the cursor in a blank and press it again to remove`);
      for (const [b, linked] of [[sep, false], [link, true]]) {
        b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
        b.onclick = () => { if (toggleBlank(c.ed, linked)) refresh(); else c.ed.focus(); };
      }
      tools.append(sep, link, keys);
      c.tools = { sep, link };
      c.body.append(c.ed, tools);
    } else {
      const [l1, l2] = LABELS[c.type];
      c.front = editor('front', clean(c.frontHtml), l1);
      c.back = editor('back', clean(c.backHtml), l2);
      const f1 = el('div', 'cp-field'); f1.append(el('label', null, l1), c.front);
      const f2 = el('div', 'cp-field'); f2.append(el('label', null, l2), c.back);
      const arrow = el('div', 'cp-arrow', c.type === 'basic' ? '→' : '⇄');
      arrow.title = c.type === 'basic' ? 'One card: question → answer' : 'Two cards: term → definition and definition → term';
      c.body.append(f1, arrow, f2);
    }
    refresh();
  }

  // Keep text when switching type
  function switchType(c, t) {
    if (t === c.type) return;
    if (c.type === 'cloze') {
      const marks = [...c.ed.querySelectorAll('mark.blank')];
      const answerText = marks.map((m) => serialize(m, true).trim()).join(', ');
      const copy = c.ed.cloneNode(true);
      copy.querySelectorAll('mark.blank').forEach((m) => m.replaceWith('____'));
      c.frontHtml = serialize(copy).trim();
      c.backHtml = answerText;
    } else {
      c.frontHtml = serialize(c.front).trim();
      c.backHtml = serialize(c.back).trim();
    }
    if (t === 'cloze') {
      const front = c.frontHtml.replace(/\s*\?\s*$/, '');
      c.text = c.backHtml ? `${front} – {{c1::${c.backHtml}}}` : front;
    }
    c.type = t;
    renderBody(c);
  }

  function addTile(d, focus) {
    const c = { ...d, frontHtml: d.front, backHtml: d.back, state: 'draft' };
    c.tile = el('div', 'cp-card');
    const top = el('div', 'cp-top');
    const types = el('div', 'cp-types');
    c.typeBtns = TYPES.map(([t, label]) => { const b = el('button', null, label); b.dataset.t = t; b.onclick = () => switchType(c, t); types.appendChild(b); return b; });
    const x = el('button', 'cp-x', '×');
    x.title = 'Remove this card';
    x.onclick = () => { cards.splice(cards.indexOf(c), 1); c.tile.remove(); refresh(); };
    top.append(types, el('span', 'sep'), x);
    c.body = el('div', 'cp-body');

    // extras: why + picture
    const extras = el('div', 'cp-extras');
    c.why = editor('why', clean(d.why), 'Why? (optional, shown under the answer)');
    const whyRow = el('div', 'cp-why'); whyRow.append(el('span', 'cp-why-label', 'Why'), c.why);
    const pic = el('div', 'cp-pic');
    const renderPic = () => {
      pic.innerHTML = '';
      // A picture that isn't shown (no preview) can't be removed with ×, so never send it
      if (c.image && !images[c.image]) c.image = '';
      if (c.image && images[c.image]) {
        const box = el('div', 'cp-img');
        const img = el('img'); img.src = images[c.image]; img.alt = c.image;
        const rm = el('button', null, '×'); rm.title = 'Remove picture'; rm.onclick = () => { c.image = ''; renderPic(); };
        box.append(img, rm); pic.appendChild(box);
      } else if (Object.keys(images).length) {
        const addPic = el('button', 'cp-addpic', '+ Slide picture');
        addPic.onclick = () => {
          if (pic.querySelector('.cp-picker')) return pic.querySelector('.cp-picker').remove();
          const grid = el('div', 'cp-picker');
          for (const [name, src] of Object.entries(images)) {
            const b = el('button'); const im = el('img'); im.src = src; b.appendChild(im); b.title = name;
            b.onclick = () => { c.image = name; renderPic(); };
            grid.appendChild(b);
          }
          pic.appendChild(grid);
        };
        pic.appendChild(addPic);
      }
    };
    extras.append(whyRow, pic);

    // footer: section, hide-heading, add
    const bottom = el('div', 'cp-bottom');
    const sel = el('select');
    for (const s of sections) sel.add(new Option(s, s));
    sel.add(new Option(NEW_SECTION_LABEL, ''));
    sel.value = d.section || '';
    sel.onchange = () => { c.section = sel.value; };
    const nh = el('button', 'cp-nh', 'Hide heading');
    nh.title = 'Leave the section heading off this card (use it when the heading gives the answer away)';
    nh.classList.toggle('on', !!c.nh);
    nh.onclick = () => { c.nh = !c.nh; nh.classList.toggle('on', c.nh); };
    c.err = el('span', 'cp-err');
    c.done = el('span', 'cp-done');
    c.addBtn = el('button', 'cp-add primary', 'Add');
    c.addBtn.onclick = () => add([c]);
    bottom.append(el('span', 'cp-sec-label', 'Section'), sel, nh, el('span', 'sep'), c.err, c.done, c.addBtn);

    c.tile.append(top, c.body, extras, bottom);
    list.appendChild(c.tile);
    cards.push(c);
    renderBody(c);
    renderPic();
    if (focus) (c.front || c.ed)?.focus();
    return c;
  }

  newBtn.onclick = () => {
    const last = cards[cards.length - 1];
    addTile({ type: 'basic', front: '', back: '', text: '', why: '', image: '', section: last?.section || '', nh: false }, true);
  };

  // Show "Remove blank" when the cursor is inside a blank
  const onSel = () => {
    if (!panel.isConnected) return document.removeEventListener('selectionchange', onSel);
    const node = window.getSelection()?.anchorNode;
    for (const c of cards) {
      if (c.type !== 'cloze' || !c.tools) continue;
      const inBlank = node && c.ed.contains(node) && blankAt(node, c.ed);
      c.tools.sep.textContent = inBlank ? 'Remove blank' : 'Make blank';
      c.tools.link.hidden = !!inBlank;
    }
  };
  document.addEventListener('selectionchange', onSel);

  api.suggestCards({ requestId, contextId, question, answer }).then((r) => {
    loading = false;
    cancel.remove();
    if (!panel.isConnected) return;
    sections = r.sections || [];
    images = r.images || {};
    status.textContent = r.cards.length ? 'Edit any card, then add the ones you want.' : 'Nothing new to add: those facts are already in your cards. You can still write one.';
    for (const d of r.cards) addTile(d);
    foot.hidden = false;
    refresh();
  }).catch((e) => {
    loading = false;
    cancel.remove();
    if (!panel.isConnected) return;
    status.textContent = cleanErr(e);
    status.classList.add('error-text');
    foot.hidden = false;
    addAll.hidden = true;
  });
}
