// AnkiPapers (personal edition): find a lecture's paper and send new cards to it.
//
// Anki Papers keeps its own copy of every paper inside Anki, so Margin never edits .md files. A small
// bridge in the add-on (gui/margin_bridge.py) shares the papers through Margin's data folder:
//   ankipapers/papers.json      every paper's title, folder and text (written by the add-on)
//   ankipapers/inbox/<id>.json  cards for the add-on to add (written by Margin)
//   ankipapers/done/<id>.json   the add-on's reply
// The paper for lecture 18 is one whose title has "L18" in it. The .md it was imported from (in a course
// subfolder with "anki" in its name) is still used to find slide images in the "slides" folder next to it.
const fs = require('fs');
const path = require('path');

const ANKI_DIR_RE = /anki/i;
const CARD_RE = /(>>|<>|\{\{)/;

function lectureNumberOf(fileName) {
  const m = fileName.match(/(?:^|[\s_\-])L\s?0*(\d{1,3})(?=[\s_\-.]|$)/i);
  return m ? parseInt(m[1], 10) : null;
}

function findCardNote(coursePath, lectureNumber) {
  if (lectureNumber == null) return null;
  let dirs;
  try { dirs = fs.readdirSync(coursePath, { withFileTypes: true }).filter((e) => e.isDirectory() && ANKI_DIR_RE.test(e.name) && !e.name.startsWith('.')); }
  catch { return null; }
  const found = [];
  for (const d of dirs) {
    const dir = path.join(coursePath, d.name);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /\.md$/i.test(f) && !f.startsWith('.')); } catch { continue; }
    for (const f of files) {
      if (lectureNumberOf(f) === lectureNumber) {
        const full = path.join(dir, f);
        found.push({ path: full, name: f.replace(/\.md$/i, ''), dir, mtime: fs.statSync(full).mtimeMs });
      }
    }
  }
  // If a lecture has more than one note (e.g. split by slide range), use the most recently edited
  found.sort((a, b) => b.mtime - a.mtime);
  return found[0] || null;
}

function headings(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const m = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (m) out.push({ level: m[1].length, text: m[2], line: i });
  });
  return out;
}

function existingCards(text, maxChars = 14000) {
  const lines = text.split('\n').filter((l) => CARD_RE.test(l) && !/^\s*&&/.test(l)).map((l) => l.trim());
  let out = lines.join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars) + '\n…';
  return { count: lines.length, text: out };
}

// Images for this lecture that cards may link to, e.g. slides/biol2030_l18_s05.png
function slideImages(note, lectureNumber) {
  if (!note) return [];
  const dir = path.join(note.dir, 'slides');
  try {
    const n = String(lectureNumber).padStart(2, '0');
    const re = new RegExp(`_l0*${lectureNumber}_s\\d+\\.(png|jpe?g)$`, 'i');
    return fs.readdirSync(dir).filter((f) => re.test(f) || f.toLowerCase().includes(`_l${n}_`)).sort();
  } catch { return []; }
}

function countCards(block) {
  return block.split('\n').filter((l) => CARD_RE.test(l) && !/^\s*&&/.test(l)).length;
}

// Make Claude's lines safe for the AnkiPapers parser
function cleanBlock(block, note) {
  const fixes = [];
  const out = [];
  for (let line of String(block || '').replace(/\r/g, '').split('\n')) {
    if (/^\s*```/.test(line)) continue;
    line = line.replace(/\t/g, '    ');
    const lead = line.match(/^ */)[0].length;
    if (lead % 4) { line = ' '.repeat(Math.floor(lead / 4) * 4) + line.trimStart(); fixes.push('indent'); }
    const body = line.trimStart();
    const indent = line.slice(0, line.length - body.length);
    let b = body;
    if (/^\d+\.\s+/.test(b) && CARD_RE.test(b)) { b = b.replace(/^\d+\.\s+/, ''); fixes.push('numbering'); }
    if (b.includes('<>') && b.includes('>>')) { b = b.replace(/\s*<>\s*/g, ' / '); fixes.push('mixed'); }
    // Unnumbered clozes containing a colon make no card: number them after the highest on the line
    if (/\{\{(?!c\d+::)[^}]*:[^}]*\}\}/.test(b)) {
      let n = Math.max(0, ...[...b.matchAll(/\{\{c(\d+)::/g)].map((m) => +m[1]));
      b = b.replace(/\{\{(?!c\d+::)([^}]*)\}\}/g, (_m, inner) => `{{c${++n}::${inner}}}`);
      fixes.push('cloze');
    }
    // Drop image lines that point at files that don't exist
    const img = b.match(/^!\[[^\]]*\]\(([^)]+)\)\s*$/);
    if (img && (!note || !fs.existsSync(path.join(note.dir, img[1])))) { fixes.push('image'); continue; }
    if (/^!\[\[/.test(b)) { fixes.push('image'); continue; }
    out.push((indent + b).replace(/\s+$/, ''));
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { block: out.join('\n'), fixes: [...new Set(fixes)] };
}

const NEW_SECTION = 'Added from Margin';

function readSnapshot(bridgeDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'papers.json'), 'utf8'));
    return Array.isArray(data.papers) ? data : null;
  } catch { return null; }
}

// The paper for this lecture: right lecture number, and the same title as the .md it came from, or a
// title/folder that shares a word with the course name ("Animals - BIO 230" → animals, 230)
function findPaper(snapshot, courseName, lectureNumber, noteName) {
  if (!snapshot || lectureNumber == null) return null;
  const cands = snapshot.papers.filter((p) => lectureNumberOf(p.title || '') === lectureNumber);
  if (!cands.length) return null;
  const norm = (x) => String(x || '').toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
  if (noteName) { const exact = cands.find((p) => norm(p.title) === norm(noteName)); if (exact) return exact; }
  // Otherwise the paper that best matches the course: its number ("3200") counts most; words shared by
  // every course in a subject ("biol") count for nothing, so BIOL 2030 L14 can't stand in for BIOL 3200 L14.
  const split = (x) => norm(x).replace(/([a-z])(\d)/g, '$1 $2'); // "biol3110" -> "biol 3110"
  const GENERIC = new Set(['biol', 'chem', 'phys', 'math', 'psyc', 'course', 'lecture', 'lectures', 'notes', 'slides']);
  const tokens = split(courseName).split(/[^a-z0-9]+/).filter((t) => (/^\d+$/.test(t) && t.length >= 3) || (t.length >= 4 && !GENERIC.has(t)));
  const score = (p) => {
    const hay = split(p.title + ' ' + p.folder);
    return tokens.reduce((n, t) => n + (hay.includes(t) ? (/^\d+$/.test(t) ? 3 : 1) : 0), 0);
  };
  const scored = cands.map((p) => ({ p, s: score(p) }));
  const best = Math.max(...scored.map((x) => x.s));
  const pool = best > 0 ? scored.filter((x) => x.s === best).map((x) => x.p) : cands.length === 1 ? cands : [];
  return pool.sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0))[0] || null;
}

function queueCards(bridgeDir, req) {
  const inbox = path.join(bridgeDir, 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const file = path.join(inbox, `${req.id}.json`);
  fs.writeFileSync(file + '.tmp', JSON.stringify(req));
  fs.renameSync(file + '.tmp', file);
}

async function waitForResult(bridgeDir, id, timeoutMs = 8000) {
  const file = path.join(bridgeDir, 'done', `${id}.json`);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); try { fs.unlinkSync(file); } catch {} return r; } catch {}
    await new Promise((res) => setTimeout(res, 250));
  }
  return null;
}

// Claude's card objects → the shape the card editor uses
const stripCloze = (t) => String(t || '').replace(/\{\{(?:c\d+::)?(.*?)(?:::[^}]*)?\}\}/g, '$1');
const oneLine = (t) => String(t || '').replace(/[\r\n]+/g, ' ').replace(/\s*(>>|<>)\s*/g, ' – ').trim();
function normalizeCard(raw, note, sections) {
  if (!raw || typeof raw !== 'object') return null;
  let type = ['basic', 'reversible', 'cloze'].includes(raw.type) ? raw.type : null;
  const card = { type, front: '', back: '', text: '', why: oneLine(stripCloze(raw.why)), image: '', section: sections.includes(raw.section) ? raw.section : '', nh: !!raw.hide_heading };
  if (type === 'cloze' || (!type && /\{\{/.test(raw.text || ''))) {
    card.type = 'cloze';
    card.text = String(raw.text || '').replace(/[\r\n]+/g, ' ').replace(/\s*(>>|<>)\s*/g, ' – ').trim();
    if (!/\{\{/.test(card.text)) return null;
  } else {
    card.type = type || 'basic';
    card.front = oneLine(stripCloze(raw.front));
    card.back = oneLine(stripCloze(raw.back));
    if (!card.front || !card.back) return null;
  }
  const img = String(raw.image || '').replace(/^slides\//, '');
  if (img && note && fs.existsSync(path.join(note.dir, 'slides', img))) card.image = img;
  return card;
}

// ---------- Asking Claude for card drafts ----------
const CARDS_INSTRUCTIONS = ({ question, answer, sections, existing, images }) => `Turn the useful facts from the answer below into new flashcards for the student's AnkiPapers note for this lecture.

<question>${question}</question>
<answer>
${answer}
</answer>

<note_sections>
${sections.join('\n') || '(none)'}
</note_sections>

<cards_already_in_the_note>
${existing || '(none)'}
</cards_already_in_the_note>

<slide_images_available>
${images.join('\n') || '(none)'}
</slide_images_available>

Card rules:
- Only make cards for facts that are in the answer and are worth remembering for an exam. Usually 1-5 cards; zero is fine if the answer adds nothing new.
- Never repeat a fact that is already covered by a card in the note.
- One fact per card. Answers under 12 words.
- Each question must make sense on its own a month from now: name the process, organism or structure it is about.
- Ask specific questions, never "What is important about X?" or "Describe X."
- Reversible (Term <> Definition) only for term-definition pairs. Basic (Question >> Answer) for functions, causes and mechanisms.
- Cloze for numbers, sequences, directions and lists of 4 or fewer: {{a}} and {{b}} makes separate cards; {{c1::a}} and {{c1::b}} makes one linked card. A cloze containing a colon must be numbered: {{c1::3:1}}.
- For processes, one card per step. For look-alike pairs, one card on the difference.
- Keep the slides' wording and terminology. Fix obvious typos only.

Formatting inside card text: <b>bold</b>, <i>italic</i>, <sub>, <sup> only. No Markdown.

Respond with only JSON, no other text, in this shape:
{"cards": [
  {"type": "basic", "front": "question", "back": "answer", "why": "", "image": "", "section": "", "hide_heading": false},
  {"type": "reversible", "front": "term", "back": "definition", "why": "", "image": "", "section": "", "hide_heading": false},
  {"type": "cloze", "text": "sentence with {{c1::a blank}} and {{c2::another}}", "why": "", "image": "", "section": "", "hide_heading": false}
]}
- type: "basic", "reversible" or "cloze". Basic and reversible use front and back; cloze uses text. Never put {{ }} in a basic or reversible card.
- In cloze text, number every blank: different numbers make separate cards, the same number makes one linked card.
- why: optional short reason drawn from the slides (empty string if none).
- image: optional, the exact file name of one image from slide_images_available that shows what the card is about (empty string if none).
- section: the exact text of the note section the card belongs in, from note_sections, or "" if none fits.
- hide_heading: true only when the section heading would give the answer away.`;

// callClaude comes from lib/ai.js; returns the drafts Claude wrote (normalised later by normalizeCard)
async function draftCards(callClaude, { question, answer, sections, existing, images, ...opts }) {
  const text = await callClaude({ ...opts, history: [], kind: 'cards', content: CARDS_INSTRUCTIONS({ question, answer, sections, existing, images }) });
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude didn’t return any cards. Try again.');
  const data = JSON.parse(text.slice(start, end + 1));
  return Array.isArray(data.cards) ? data.cards : [];
}

module.exports = { draftCards, normalizeCard, findCardNote, headings, existingCards, slideImages, cleanBlock, countCards, readSnapshot, findPaper, queueCards, waitForResult, NEW_SECTION };
