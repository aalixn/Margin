// "Show me where": finds the slides an answer (or one sentence of it) came from, on this Mac, by
// matching words against each slide's text. Uses the full read (figures, handwriting) when there is one.
const { words } = require('./follow');

const TAG_RE = /<\/?(lec|add)>/g;

function splitDeep(deep, totalPages) {
  const pages = Array.from({ length: totalPages || 0 }, () => '');
  for (const m of String(deep).matchAll(/---\s*Slide\s+(\d+)\s*---\s*\n([\s\S]*?)(?=\n---\s*Slide\s+\d+\s*---|$)/g)) {
    const i = +m[1] - 1;
    if (i >= 0) pages[i] = (pages[i] || '') + '\n' + m[2];
  }
  return pages;
}

function buildIndex(pages) {
  const sets = pages.map((p) => new Set(words(p || '')));
  const df = new Map();
  for (const s of sets) for (const w of s) df.set(w, (df.get(w) || 0) + 1);
  const n = Math.max(sets.length, 1);
  const weight = (w) => Math.log(1 + n / (df.get(w) || 1));
  const norms = sets.map((s) => Math.sqrt([...s].reduce((sum, w) => sum + weight(w) ** 2, 0)) || 1);
  return { sets, weight, norms, vocab: new Set(df.keys()) };
}

// Ranked slides for a piece of text: [{ slide, score }]
function rank(index, text) {
  const ws = [...new Set(words(String(text).replace(TAG_RE, '')))].filter((w) => index.vocab.has(w));
  if (ws.length < 2) return [];
  const qNorm = Math.sqrt(ws.reduce((s, w) => s + index.weight(w) ** 2, 0)) || 1;
  const out = [];
  index.sets.forEach((set, i) => {
    let dot = 0;
    let hits = 0;
    for (const w of ws) if (set.has(w)) { dot += index.weight(w) ** 2; hits++; }
    if (hits >= 2) out.push({ slide: i + 1, score: dot / (qNorm * index.norms[i]), hits });
  });
  return out.sort((a, b) => b.score - a.score);
}

// The one slide a sentence most likely came from, or null
function slideForText(index, text) {
  const [best, second] = rank(index, text);
  if (!best || best.score < 0.18) return null;
  if (second && best.score - second.score < 0.02 && best.hits < 3) return null;
  return best.slide;
}

// The main slides behind a whole answer: match each lecture-sourced sentence, then rank slides by how
// many sentences point at them (ties broken by match strength). Falls back to the whole answer.
function slidesForAnswer(index, answer) {
  const lec = [...String(answer).matchAll(/<lec>([\s\S]*?)<\/lec>/g)].map((m) => m[1]);
  const parts = (lec.length ? lec : [String(answer).replace(TAG_RE, '')])
    .flatMap((p) => p.split(/(?<=[.!?;:])\s+|\n+/))
    .filter((p) => p.trim().length > 12);
  const votes = new Map();
  for (const p of parts) {
    const [best] = rank(index, p);
    if (best && best.score >= 0.18) {
      const v = votes.get(best.slide) || { slide: best.slide, n: 0, score: 0 };
      v.n++; v.score += best.score;
      votes.set(best.slide, v);
    }
  }
  let slides = [...votes.values()].sort((a, b) => b.n - a.n || b.score - a.score).map((v) => v.slide);
  if (!slides.length) slides = rank(index, answer).filter((r) => r.score >= 0.15).slice(0, 3).map((r) => r.slide);
  return slides.slice(0, 4).sort((a, b) => a - b);
}

module.exports = { splitDeep, buildIndex, rank, slideForText, slidesForAnswer };
