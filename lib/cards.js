// AnkiPapers notes (personal edition): find the flashcard note for a lecture, and add cards to it.
//
// A course folder can have a subfolder with "anki" in its name holding one AnkiPapers .md note per
// lecture. The note for lecture 18 is the .md whose name has "L18" in it (e.g. "BIO 101 L18 - Topic.md",
// "L18 Topic.md" or "L18_Topic.md"). Slide images used by cards live in a "slides" folder next to it.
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
    if (img && note && !fs.existsSync(path.join(note.dir, img[1]))) { fixes.push('image'); continue; }
    if (/^!\[\[/.test(b)) { fixes.push('image'); continue; }
    out.push((indent + b).replace(/\s+$/, ''));
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { block: out.join('\n'), fixes: [...new Set(fixes)] };
}

const NEW_SECTION = 'Added from Margin';

// Insert the block at the end of the chosen section (before the next heading at the same or a higher level)
function insertBlock(text, sectionText, block) {
  const lines = text.replace(/\r/g, '').split('\n');
  const hs = headings(text);
  const h = sectionText && hs.find((x) => x.text === sectionText);
  if (!h) {
    const existing = hs.find((x) => x.text === NEW_SECTION && x.level === 2);
    if (existing) return insertBlock(text, NEW_SECTION, block);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n') + `\n\n## ${NEW_SECTION}\n\n${block}\n`;
  }
  let end = lines.length;
  for (const x of hs) if (x.line > h.line && x.level <= h.level) { end = x.line; break; }
  let at = end;
  while (at > h.line + 1 && !lines[at - 1].trim()) at--;
  const insert = ['', ...block.split('\n')];
  if (end < lines.length) insert.push('');
  lines.splice(at, end - at, ...insert);
  let out = lines.join('\n');
  if (!out.endsWith('\n')) out += '\n';
  return out;
}

function addToNote(note, sectionText, block, backupDir) {
  const before = fs.readFileSync(note.path, 'utf8');
  if (backupDir) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, `${note.name}.${Date.now()}.md`), before);
  }
  const after = insertBlock(before, sectionText, block);
  const tmp = note.path + '.margin-tmp';
  fs.writeFileSync(tmp, after);
  fs.renameSync(tmp, note.path);
  return { added: countCards(block), section: headings(before).some((x) => x.text === sectionText) ? sectionText : NEW_SECTION };
}

module.exports = { findCardNote, lectureNumberOf, headings, existingCards, slideImages, cleanBlock, insertBlock, addToNote, countCards, NEW_SECTION };
