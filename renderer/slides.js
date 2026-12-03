// Slide thumbnails for the strip and the large viewer, drawn with pdf.js
import * as pdfjs from '../node_modules/pdfjs-dist/build/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/build/pdf.worker.mjs', import.meta.url).href;

export class SlideDeck {
  constructor() {
    this.doc = null;
    this.id = null;
    this.thumbs = new Map(); // page -> canvas (cached)
  }

  async load(id, bytes) {
    if (this.id === id && this.doc) return this;
    this.close();
    this.id = id;
    this.doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
    return this;
  }

  get count() { return this.doc?.numPages || 0; }

  // width / height of page n
  async aspect(n) {
    if (!this.doc || n < 1 || n > this.count) return 4 / 3;
    const v = (await this.doc.getPage(n)).getViewport({ scale: 1 });
    return v.width / v.height;
  }

  close() {
    try { this.doc?.destroy(); } catch { /* ignore */ }
    this.doc = null;
    this.id = null;
    this.thumbs.clear();
  }

  // Draws page n (1-based) into canvas at the given CSS width
  async render(n, canvas, cssWidth) {
    if (!this.doc || n < 1 || n > this.count) return;
    const page = await this.doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const dpr = window.devicePixelRatio || 1;
    const scale = (cssWidth / base.width) * dpr;
    const vp = page.getViewport({ scale });
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    canvas.style.aspectRatio = `${vp.width} / ${vp.height}`;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  }

  // A small copy of a page's thumbnail (for chips), or null if it isn't drawn yet
  copyThumb(n, height) {
    const src = this.thumbs.get(n);
    if (!src || !src.width) return null;
    const c = document.createElement('canvas');
    c.height = height * (window.devicePixelRatio || 1);
    c.width = Math.round((src.width / src.height) * c.height);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
}
