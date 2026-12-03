// Pulls the text out of a lecture PDF, one entry per slide, and caches it so each deck is only read once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let unpdf = null;
async function getUnpdf() {
  if (!unpdf) unpdf = await import('unpdf');
  return unpdf;
}

function cacheKey(filePath, stat) {
  return crypto.createHash('sha1').update(`${filePath}|${stat.size}|${stat.mtimeMs}`).digest('hex');
}

function tidy(text) {
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

async function extractSlides(filePath, cacheDir) {
  const stat = fs.statSync(filePath);
  const key = cacheKey(filePath, stat);
  const cacheFile = path.join(cacheDir, `${key}.json`);
  if (fs.existsSync(cacheFile)) {
    try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* re-extract */ }
  }
  const { getDocumentProxy, extractText } = await getUnpdf();
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(filePath)));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = text.map(tidy);
  const chars = pages.reduce((n, p) => n + p.length, 0);
  const result = {
    file: filePath,
    totalPages,
    pages,
    chars,
    // Mostly-picture decks give very little text; the UI warns when that happens.
    lowText: chars / Math.max(totalPages, 1) < 40,
  };
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(result));
  return result;
}

function slidesAsPromptText(slides) {
  return slides.pages
    .map((p, i) => `--- Slide ${i + 1} ---\n${p || '(no text on this slide; it is mostly an image)'}`)
    .join('\n\n');
}

module.exports = { extractSlides, slidesAsPromptText, deepFile };

// ---------- Deep reads (Claude's full read of a deck: text, figures and handwriting) ----------
function deepSourceFile(lecture) {
  // The annotated copy has the handwriting, so it's the better one to read when it exists.
  return lecture.annotatedPath || lecture.slidesPath;
}

function deepFile(lecture, deepDir) {
  const file = deepSourceFile(lecture);
  const stat = fs.statSync(file);
  return path.join(deepDir, `${cacheKey(file, stat)}.txt`);
}

function readDeep(lecture, deepDir) {
  try { return fs.readFileSync(deepFile(lecture, deepDir), 'utf8'); } catch { return null; }
}

function writeDeep(lecture, deepDir, text) {
  fs.mkdirSync(deepDir, { recursive: true });
  fs.writeFileSync(deepFile(lecture, deepDir), text);
}

module.exports.deepSourceFile = deepSourceFile;
module.exports.readDeep = readDeep;
module.exports.writeDeep = writeDeep;
