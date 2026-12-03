// Turns Claude's tagged Markdown into colour-coded HTML, and animates words in as they stream.
import { marked } from '../node_modules/marked/lib/marked.esm.js';
import DOMPurify from '../node_modules/dompurify/dist/purify.es.mjs';

marked.setOptions({ gfm: true, breaks: false });

const TAG_RE = /<(\/?)(lec|add)>/g;
const BLOCK_PREFIX_RE = /^(\s*(?:(?:[-*+]|\d+[.)])\s+|#{1,6}\s+|>\s?)*)([\s\S]*)$/;

// Wrap one line of text in a source span, keeping list/heading markers outside the span.
function wrapLine(line, cls) {
  if (!cls || !line.trim()) return line;
  if (/^\s*(\|.*\||[-:| ]+|```.*)\s*$/.test(line)) return line; // leave table rows/fences alone
  const m = line.match(BLOCK_PREFIX_RE);
  const prefix = m ? m[1] : '';
  const rest = m ? m[2] : line;
  if (!rest.trim()) return line;
  return `${prefix}<span class="src ${cls}">${rest}</span>`;
}

// Tagged text -> Markdown with <span class="src lec|add"> around each sourced run.
// Works on partial (still streaming) text: an unclosed tag simply stays open.
export function tagsToMarkdown(text) {
  text = text.replace(/<\/?(?:l(?:ec?)?|a(?:dd?)?)?$/, ''); // drop a half-written tag at the very end
  let out = '';
  let current = null;
  let last = 0;
  const emit = (chunk) => {
    if (!chunk) return;
    out += chunk.split('\n').map((l) => wrapLine(l, current)).join('\n');
  };
  for (const m of text.matchAll(TAG_RE)) {
    emit(text.slice(last, m.index));
    current = m[1] ? null : m[2];
    last = m.index + m[0].length;
  }
  emit(text.slice(last));
  // Drop empty spans left behind by tags that wrapped nothing
  return out.replace(/<span class="src (lec|add)"><\/span>/g, '');
}

export function toHtml(text) {
  const html = marked.parse(tagsToMarkdown(text));
  return DOMPurify.sanitize(html, { ADD_ATTR: ['class'] });
}

// Plain-text version (tags removed) for copying.
export function toPlain(text) {
  return text.replace(TAG_RE, '');
}

const WORD_MS = 9;    // stagger between words
const MAX_LAG = 220;  // never let the animation fall more than this far behind the text
const ANIM_MS = 420;  // length of each word's fade-in

// Streams an answer into `el`, animating only the words that are new.
export class StreamRenderer {
  constructor(el) {
    this.el = el;
    this.text = '';
    this.revealAt = []; // word index -> timestamp when it started appearing
    this.lastReveal = 0;
    this.pending = false;
  }

  push(chunk) {
    this.text += chunk;
    this.schedule();
  }

  setFull(text) {
    this.text = text;
    this.render(true);
  }

  schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.render(false); });
  }

  render(instant) {
    this.el.innerHTML = toHtml(this.text);
    const now = performance.now();
    const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let i = 0;
    for (const node of nodes) {
      if (!node.nodeValue.trim()) continue;
      const frag = document.createDocumentFragment();
      for (const part of node.nodeValue.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
        const span = document.createElement('span');
        span.className = 'w';
        span.textContent = part;
        if (!instant) {
          if (this.revealAt[i] === undefined) {
            this.lastReveal = Math.max(now, Math.min(this.lastReveal + WORD_MS, now + MAX_LAG));
            this.revealAt[i] = this.lastReveal;
          }
          const age = now - this.revealAt[i];
          if (age < ANIM_MS) {
            span.classList.add('in');
            span.style.animationDelay = `${-age}ms`;
          }
        }
        frag.appendChild(span);
        i++;
      }
      node.parentNode.replaceChild(frag, node);
    }
    if (instant) this.revealAt = new Array(i).fill(0);
  }
}
