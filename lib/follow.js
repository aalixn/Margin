// Auto-follow: works out which slide you're looking at by reading your screen, entirely on this Mac.
// Every few seconds it takes a small screenshot, blanks out Margin's own windows, reads the text with
// on-device OCR (tesseract.js), and matches it against the text of each slide. Nothing is sent anywhere.
const fs = require('fs');
const path = require('path');
const { desktopCapturer, screen, systemPreferences, nativeImage, powerMonitor } = require('electron');

// Checks every 3s while slides are changing; slows down when the screen stays the same, on battery,
// and pauses entirely while the Mac is locked or asleep.
const FAST_MS = 3000;
const BATTERY_MS = 5000;
const SLOW_MS = 8000;      // nothing has changed for about a minute
const SLOWEST_MS = 15000;  // nothing has changed for several minutes, or the screen is locked
const STOP = new Set('that this with from have were they their them than then there these those which while what when where will would could should about into onto over under also more most such only very each other some your lecture slide slides page figure table using used between because'.split(' '));

function words(text) {
  return (text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).filter((w) => !STOP.has(w));
}

// Pre-computes, for each slide, its word set and how distinctive each word is across the deck.
function buildIndex(pages) {
  const sets = pages.map((p) => new Set(words(p)));
  const df = new Map();
  for (const s of sets) for (const w of s) df.set(w, (df.get(w) || 0) + 1);
  const n = Math.max(sets.length, 1);
  const weight = (w) => Math.log(1 + n / (df.get(w) || 1));
  const totals = sets.map((s) => [...s].reduce((sum, w) => sum + weight(w), 0));
  return { sets, weight, totals, vocab: new Set(df.keys()) };
}

// Scores every slide against the text on screen, best first: [{ i (0-based), score, hits }]
function rankSlides(index, screenText) {
  const seen = new Set(words(screenText));
  if (seen.size < 3) return [];
  // Words on screen that belong to this deck at all (ignores browser chrome, video titles, etc.)
  const deckWords = [...seen].filter((w) => index.vocab.has(w));
  const scores = index.sets.map((set, i) => {
    if (!set.size || !index.totals[i]) return { i, score: 0, hits: 0 };
    let got = 0;
    let hits = 0;
    for (const w of set) if (seen.has(w)) { got += index.weight(w); hits++; }
    // recall: how much of the slide is on screen; precision: how much of the on-screen deck text is this slide.
    // Both matter, so a slide that builds on the previous one (more bullets) isn't confused with it.
    const recall = got / index.totals[i];
    const precision = hits / Math.max(deckWords.length, 1);
    return { i, score: Math.sqrt(recall * precision) * Math.min(1, hits / 6), hits };
  }).filter((x) => x.hits >= 3);
  return scores.sort((a, b) => b.score - a.score);
}

// Returns { slide (1-based), score, margin } for the best match, or null if nothing fits well.
function matchSlide(index, screenText) {
  const [best, second = { score: 0 }] = rankSlides(index, screenText);
  if (!best || best.score < 0.3) return null;
  return { slide: best.i + 1, score: best.score, margin: best.score - second.score };
}

// Paints Margin's own windows white in a screenshot of one display, so its answers and slide strip
// are never read as "what you're looking at". Returns the image and how much of the display was covered.
function maskImage(img, display, rects) {
  const { width, height } = img.getSize();
  const bitmap = Buffer.from(img.toBitmap());
  const sx = width / display.bounds.width;
  const sy = height / display.bounds.height;
  let covered = 0;
  for (const b of rects) {
    const x0 = Math.max(0, Math.floor((b.x - display.bounds.x) * sx));
    const y0 = Math.max(0, Math.floor((b.y - display.bounds.y) * sy));
    const x1 = Math.min(width, Math.ceil((b.x + b.width - display.bounds.x) * sx));
    const y1 = Math.min(height, Math.ceil((b.y + b.height - display.bounds.y) * sy));
    if (x1 <= x0 || y1 <= y0) continue;
    covered += (x1 - x0) * (y1 - y0);
    for (let y = y0; y < y1; y++) bitmap.fill(255, (y * width + x0) * 4, (y * width + x1) * 4);
  }
  return { img: nativeImage.createFromBitmap(bitmap, { width, height }), covered: Math.min(1, covered / (width * height)) };
}

function screenPermission() {
  if (process.platform !== 'darwin') return 'granted';
  try { return systemPreferences.getMediaAccessStatus('screen'); } catch { return 'unknown'; }
}

async function newOcrWorker() {
  const { createWorker } = require('tesseract.js');
  // The compact LSTM model: same accuracy as the default for slide text, at a quarter of the size
  const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
  return createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none', logger: () => {} });
}

// One look at the screen, when you ask a question (no background watching).
// Keeps its text reader loaded for a few minutes after use, then frees it.
class ScreenReader {
  constructor({ getMaskWindows }) {
    this.getMaskWindows = getMaskWindows;
    this.worker = null;
    this.idleTimer = null;
  }

  async ocr(png) {
    clearTimeout(this.idleTimer);
    if (!this.worker) this.worker = newOcrWorker();
    const worker = await this.worker;
    try {
      const { data } = await worker.recognize(png);
      return data.text || '';
    } finally {
      this.idleTimer = setTimeout(() => this.release(), 3 * 60 * 1000);
    }
  }

  release() {
    clearTimeout(this.idleTimer);
    const w = this.worker;
    this.worker = null;
    w?.then((x) => x.terminate()).catch(() => {});
  }

  // Every display, with Margin's windows painted out, most visible first: [{ display, img, visible }]
  async captureAll() {
    const displays = screen.getAllDisplays();
    const maxW = Math.max(...displays.map((d) => d.size.width));
    const maxH = Math.max(...displays.map((d) => d.size.height));
    const scale = Math.min(1, 1600 / maxW);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(maxW * scale), height: Math.round(maxH * scale) } });
    const rects = this.getMaskWindows();
    const out = [];
    for (const d of displays) {
      const src = sources.find((x) => String(x.display_id) === String(d.id)) || (displays.length === 1 ? sources[0] : null);
      if (!src || src.thumbnail.isEmpty()) continue;
      const { img, covered } = maskImage(src.thumbnail, d, rects);
      out.push({ display: d, img, visible: 1 - covered });
    }
    return out.sort((a, b) => b.visible - a.visible);
  }
}

class Follower {
  constructor({ getMaskWindows, onSlide, onStatus, debugDir }) {
    this.debugDir = debugDir;
    this.debugLeft = 0;
    this.getMaskWindows = getMaskWindows;
    this.onSlide = onSlide;
    this.onStatus = onStatus;
    this.index = null;
    this.timer = null;
    this.busy = false;
    this.worker = null;
    this.lastThumb = null;
    this.candidate = null;
    this.current = null;
    this.status = 'off';
  }

  setStatus(s) {
    if (s !== this.status) { this.status = s; this.onStatus?.(s); }
  }

  setSlides(pages) {
    this.index = pages ? buildIndex(pages) : null;
    this.lastThumb = null;
    this.candidate = null;
    this.current = null;
  }

  async start(pages) {
    this.setSlides(pages);
    this.debugLeft = 15; // keep a short record of the first checks, for troubleshooting
    try { fs.unlinkSync(path.join(this.debugDir, 'follow-debug.json')); } catch {}
    this.debug({ event: 'start', pages: pages?.length || 0, wordsPerSlide: (this.index?.sets || []).map((x) => x.size) });
    if (this.timer) return;
    this.setStatus('starting');
    this.same = 0;
    this.timer = true;
    this.loop();
  }

  nextDelay() {
    if (this.paused()) return SLOWEST_MS;
    const base = powerMonitor.isOnBatteryPower?.() ? BATTERY_MS : FAST_MS;
    if (this.same > 60) return SLOWEST_MS;
    if (this.same > 15) return SLOW_MS;
    return base;
  }

  paused() {
    try { return ['locked'].includes(powerMonitor.getSystemIdleState(30)); } catch { return false; }
  }

  loop() {
    if (!this.timer) return;
    const run = this.paused() ? Promise.resolve() : this.tick().catch((e) => this.debug({ error: String(e?.stack || e) }));
    run.finally(() => { if (this.timer) this.timer = setTimeout(() => this.loop(), this.nextDelay()); });
  }

  stop() {
    if (this.timer && this.timer !== true) clearTimeout(this.timer);
    this.timer = null;
    this.setStatus('off');
    if (this.worker) { this.worker.terminate().catch(() => {}); this.worker = null; }
  }

  // Writes what auto-follow last saw (follow-debug.json + follow-last.png) in Margin's data folder.
  // Only for the first few checks after turning it on, so it costs nothing while you study.
  debug(info, img) {
    if (!this.debugDir || this.debugLeft <= 0) return;
    this.debugLeft--;
    try {
      const file = path.join(this.debugDir, 'follow-debug.json');
      let log = [];
      try { log = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      log.push({ time: new Date().toISOString(), permission: this.permission(), status: this.status, slides: this.index?.sets.length || 0, ...info });
      fs.writeFileSync(file, JSON.stringify(log.slice(-30), null, 1));
      if (img) fs.writeFileSync(path.join(this.debugDir, 'follow-last.png'), img.toPNG());
    } catch {}
  }

  permission() { return screenPermission(); }

  async ocr(png) {
    if (!this.worker) this.worker = await newOcrWorker();
    const { data } = await this.worker.recognize(png);
    return data.text || '';
  }

  async capture() {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const scale = Math.min(1, 1600 / display.size.width);
    const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) return null;
    return maskImage(src.thumbnail, display, this.getMaskWindows()).img;
  }

  async tick() {
    if (this.busy || !this.index) return;
    const perm = this.permission();
    if (perm === 'denied' || perm === 'restricted') { this.debug({ blocked: perm }); this.setStatus('needs-permission'); return; }
    this.busy = true;
    try {
      const img = await this.capture();
      if (!img) { this.debug({ capture: 'empty' }); this.setStatus(perm === 'granted' ? 'watching' : 'needs-permission'); return; }
      if (this.permission() !== 'granted' && process.platform === 'darwin') { this.setStatus('needs-permission'); return; }
      this.setStatus('watching');
      // Skip the OCR when the screen hasn't changed
      const tiny = img.resize({ width: 48, quality: 'good' }).toBitmap();
      if (this.lastThumb && tiny.length === this.lastThumb.length) {
        let diff = 0;
        for (let i = 0; i < tiny.length; i += 4) diff += Math.abs(tiny[i] - this.lastThumb[i]);
        if (diff / (tiny.length / 4) < 2) { this.same++; return; }
      }
      this.same = 0;
      this.lastThumb = tiny;
      const text = await this.ocr(img.toPNG());
      const m = matchSlide(this.index, text);
      const seen = words(text);
      this.debug({ size: img.getSize(), screenWords: seen.length, deckWords: seen.filter((w) => this.index.vocab.has(w)).length, sample: seen.slice(0, 40).join(' '), match: m }, img);
      if (!m) return;
      // Switch only when it's a clear winner, or when the same slide wins twice in a row
      const confident = m.score > 0.6 && m.margin > 0.15;
      if (m.slide === this.current) { this.candidate = null; return; }
      if (confident || this.candidate === m.slide) {
        this.current = m.slide;
        this.candidate = null;
        this.onSlide?.(m.slide);
      } else {
        this.candidate = m.slide;
      }
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { Follower, ScreenReader, screenPermission, rankSlides, buildIndex, words };
