// The AI layer. Two ways to reach Claude, same prompts and same streaming interface:
//  - "subscription": the Claude Agent SDK, signed in with your Claude plan (via Claude Code's login)
//  - "apikey": the Anthropic API with your own key
const os = require('os');

const MODELS = {
  haiku: { label: 'Haiku — fastest (recommended; tap “More detail” for a stronger model)', sdk: 'haiku', api: 'claude-haiku-5-5' },
  sonnet: { label: 'Sonnet — fuller explanations', sdk: 'sonnet', api: 'claude-sonnet-5-5' },
  opus: { label: 'Opus — deepest, slowest', sdk: 'opus', api: 'claude-opus-5-5' },
  auto: { label: 'Auto — Haiku decides which model answers' },
};
const RANK = { haiku: 0, sonnet: 1, opus: 2 };

const HISTORY_TURNS = 12;

// Auto mode: quick look-ups go to Haiku (fastest), anything that needs explaining goes to Sonnet.
const NEEDS_EXPLAINING = /\b(why|how|explain|compare|comparison|contrast|differ|difference|distinguish|mechanism|process|relationship|relate|connect|vs\.?|versus|walk me through|step by step|significance|importance|evaluate|predict|what would happen|what happens if|deeper|in detail|mix up|study plan|themes)\b/i;
const QUICK_LOOKUP = /^(what('s| is| are| does| do| was| were)|whats|define|definition|meaning of|who|when|where|which|is |are |does |do |name |list |give me (a|an) (concrete )?example|explain that again more simply|spell|abbreviation)/i;

function pickModel(question, kind) {
  if (kind !== 'ask') return 'sonnet';
  const q = (question || '').trim();
  if (q.length > 180) return 'sonnet';
  if (/^Explain that again more simply|^Give me a concrete example/i.test(q)) return 'haiku';
  if (NEEDS_EXPLAINING.test(q)) return 'sonnet';
  if (QUICK_LOOKUP.test(q) || q.split(/\s+/).length <= 6) return 'haiku';
  return 'sonnet';
}

const ROUTER_SYSTEM = `You route a student's question to the right AI model inside a study app. The models answer questions about the student's lecture slides.

- haiku: fastest. Simple look-ups with a short, factual answer: a definition, a term, a name, a single fact, "what is X", a quick example, re-explaining something more simply.
- sonnet: the default. Explaining a concept, a process or mechanism, "why" and "how" questions, comparing two or three things, summarising a lecture, connecting ideas, typical exam-style questions.
- opus: rare, and slowest. Only for genuinely hard reasoning: multi-step problems or calculations, integrating many lectures into one argument, subtle edge cases or apparent contradictions, designing or critiquing an experiment, or when the student says earlier answers didn't make sense.

When unsure between two, pick the faster one unless the question clearly needs depth. Reply with exactly one word: haiku, sonnet or opus.`;

function routerPrompt(question, history, focus) {
  const recent = (history || []).filter((m) => !m.kind).slice(-2)
    .map((m) => `${m.role === 'user' ? 'Student' : 'Assistant'}: ${String(m.content).replace(/<\/?(lec|add)>/g, '').slice(0, 400)}`).join('\n');
  return `${focus ? focus + '\n\n' : ''}${recent ? `Recent conversation:\n${recent}\n\n` : ''}Student's question:\n${question.slice(0, 1500)}\n\nWhich model? One word.`;
}

function parseRoute(text) {
  const m = String(text || '').toLowerCase().match(/\b(haiku|sonnet|opus)\b/);
  return m ? m[1] : null;
}

async function routeWithClaude({ provider, apiKey, question, history, focus, signal }) {
  const prompt = routerPrompt(question, history, focus);
  if (provider === 'apikey') {
    if (!apiKey) return null;
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey });
    const r = await client.messages.create({ model: MODELS.haiku.api, max_tokens: 5, system: ROUTER_SYSTEM, messages: [{ role: 'user', content: prompt }] }, { signal });
    return parseRoute(r.content?.map((b) => b.text || '').join(''));
  }
  const spare = takePool('router');
  setImmediate(() => prewarmPool('router'));
  let q;
  if (spare) {
    q = spare.claim({ prompt, options: { cwd: os.tmpdir(), model: 'haiku' } });
    let usable = true;
    try { await spare.claimed; } catch (e) { usable = String(e?.message || e).startsWith('option_not_applied'); }
    if (!usable) { try { q.close(); } catch { /* ignore */ } q = null; }
  }
  if (!q) {
    const { query } = await sdk();
    q = query({ prompt, options: { ...poolOptions('router'), model: 'haiku', cwd: os.tmpdir() } });
  }
  return parseRoute(await streamQuery(q, { signal }));
}

// Auto mode: let Haiku decide which model should answer. Obvious cases skip the extra step,
// and if the router is slow or fails, the quick rules decide instead.
async function resolveModel(opts, question) {
  const { model, kind } = opts;
  // API-key edition: every token is paid for, so everything uses the chosen model (Haiku by default)
  if (opts.lean && kind !== 'ask') return MODELS[model] && model !== 'auto' ? model : 'haiku';
  // Quizzes, study plans and full reads need at least Sonnet to be reliable
  if (kind !== 'ask') return MODELS[model] && model !== 'auto' && RANK[model] > RANK.sonnet ? model : 'sonnet';
  if (model !== 'auto' && MODELS[model]) return model;
  const q = (question || '').trim();
  if (/^Explain that again more simply|^Give me a concrete example/i.test(q)) return 'haiku';
  if (q.split(/\s+/).length <= 3 && q.length < 40) return 'haiku';
  if (process.env.MARGIN_DEMO) return pickModel(q, kind);
  const focus = typeof opts.system === 'object' ? opts.system.context.split('\n').slice(0, 2).join('\n') : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort);
  try {
    const picked = await routeWithClaude({ provider: opts.provider, apiKey: opts.apiKey, question: q, history: opts.history, focus, signal: controller.signal });
    if (picked) return picked;
  } catch { /* fall back below */ } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
  if (opts.signal?.aborted) throw new Error('aborted');
  return pickModel(q, kind);
} // how many earlier messages are sent back as context

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

// The fixed part of the instructions. A warm Claude process is started with this ahead of time.
const BASE_SYSTEM = `You are a study companion inside "Margin", an app a student uses while watching lectures and reviewing slides. The course, the lecture(s) in focus and the full lecture slides are given after these instructions.

Some lectures were read in full, with each slide's text, a description of its figures, and the student's own handwritten notes and highlights (marked "Your notes" and "You highlighted"). Others are text only. The student's handwritten notes count as part of the lecture; highlights show what they thought was important.

## How to answer

The lecture slides are the primary source of truth for this course. For every question:
1. First work out what the slides say about it, and build the answer on that.
2. Then add what the student needs for a full, clear understanding: background or prerequisite knowledge the slides assume, clearer explanations, mechanisms, examples, analogies.
3. Never contradict the slides. If the slides simplify something, or wider sources describe it differently, present the slides' version as what this course expects, then note the nuance as an addition.
4. Analogies and examples must stay consistent with the slides' content and terminology.
5. If the question has nothing to do with the lecture(s) in focus, answer briefly and say so.
6. When several lectures are in focus and it helps, say which lecture something comes from by its name (for example "from Fishes I"). Never by slide number.

## Source tags (required)

The app colour-codes your answer by source, so every piece of text you write must sit inside exactly one tag:
- <lec>…</lec> for content that comes from, restates or directly explains what the slides (or the student's notes on them) say
- <add>…</add> for anything you are adding beyond the slides

Rules for the tags:
- A tag opens and closes within a single line: one paragraph, one list item, or one heading. Never let a tag run across a line break.
- Put Markdown list markers and heading markers before the tag, and bold or italics inside it. Example:
  - <lec>**Histone acetylation** loosens chromatin</lec> <add>because the added acetyl groups neutralise the positive charge on lysines.</add>
- You may switch tags mid-sentence when the source changes.

## Style

- Never mention slide numbers or page numbers. Saying "your lecture" or "the slides" is fine.
- Answer length follows the note in the student's message: a brief answer (the default) takes 30–60 seconds to read, and a full answer is given only when the note asks for one. The student can always tap "More detail" for more.
- Plain, clear language, like a sharp tutor. No filler, no preamble, no closing offers.
- Use Markdown (bold for key terms, short lists, simple tables when comparing things).`;

// The part that changes per lecture: what's in focus and the slides themselves.
// sources: [{ number, title, text, deep }] — one per lecture in scope
function buildContext({ course, sources, scope }) {
  const lectureBlocks = sources
    .map((s) => `<lecture number="${s.number ?? ''}" title="${s.title}"${s.deep ? ' read="full: text, figures and handwriting"' : ' read="text only"'}>\n${s.text}\n</lecture>`)
    .join('\n\n');
  const what = scope
    ? `the student's current exam scope for this course: ${sources.length} lecture${sources.length === 1 ? '' : 's'} (${sources.map((s) => (s.number != null ? s.number + '. ' : '') + s.title).join('; ')})`
    : `lecture ${sources[0].number != null ? sources[0].number + ' - ' : ''}${sources[0].title}`;
  return `Course: ${course}\nIn focus: ${what}\n\n<lecture_slides>\n${lectureBlocks}\n</lecture_slides>`;
}

function buildSystemPrompt(args) {
  return { base: BASE_SYSTEM, context: buildContext(args) };
}

const DEEP_READ_SYSTEM = `You turn a lecture slide deck (PDF) into a complete, faithful text version that another AI will use as its only view of the slides. The student may have annotated the slides by hand.`;

const DEEP_READ_PROMPT = `Go through every page of this lecture PDF in order and write it out as text.

For each page, use exactly this layout:

--- Slide N ---
(the slide's text, transcribed faithfully: titles, bullets, labels, tables as simple Markdown)
Figure: (if the slide has a figure, diagram, photo, graph or chart, describe what it shows so someone who cannot see it understands it: structures and their labels, arrows and what they mean, axes and trends, key numbers. Skip purely decorative images.)
Your notes: (if there is handwriting on the slide, transcribe it word for word. Write [unclear] for anything you cannot read.)
You highlighted: (if parts of the slide are circled, underlined, highlighted or starred by hand, say which parts.)

Leave out the Figure, Your notes and You highlighted lines when they don't apply. Do not add explanations, opinions or anything that is not on the page. Do not skip pages; for a title-only or blank page, write what is there.`;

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

const QUIZ_INSTRUCTIONS = (count, focus) => `Write a ${count}-question multiple-choice quiz to test the student on ${focus}.

- Base every question on the lecture slides (including the student's own notes on them). Test understanding, not trivia: mechanisms, comparisons, cause and effect, applying a concept, interpreting a described figure.
- Mix difficulties: a couple of straightforward ones, the rest requiring real understanding.
- 4 options each, exactly one correct. Wrong options must be plausible (common misconceptions), and the correct one should not stand out by length or wording. Vary which position is correct.
- The explanation says why the right answer is right and, briefly, why the tempting wrong one is wrong. Use the <lec>…</lec> and <add>…</add> source tags inside explanations, as in your normal answers.
- Never mention slide or page numbers.

Respond with only JSON, no other text, in this shape:
{"title": "short quiz title", "questions": [{"q": "question text", "options": ["A", "B", "C", "D"], "answer": 0, "explanation": "<lec>…</lec> <add>…</add>"}]}
"answer" is the index (0-3) of the correct option.`;

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

// lean: the API-key (public) edition keeps less history and shortens old answers, since every token is paid for
function trimHistory(history, lean) {
  const keep = lean ? 6 : HISTORY_TURNS;
  return history.slice(-keep).map((m) => {
    let content = m.content;
    if (m.quote) content = `About this part of your earlier answer: "${m.quote}"\n\n${content}`;
    if (m.images?.length) content += ` [the student attached ${m.images.length === 1 ? 'a screenshot' : m.images.length + ' screenshots'}]`;
    if (lean && m.role === 'assistant' && content.length > 1200) content = content.slice(0, 1200) + ' …';
    return { role: m.role, content };
  });
}

let sdkModule = null;
async function sdk() {
  if (!sdkModule) sdkModule = await import('@anthropic-ai/claude-agent-sdk');
  return sdkModule;
}

function sdkEnv(maxTokens) {
  const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'margin/0.4.0' };
  delete env.ANTHROPIC_API_KEY; // make sure the subscription login is used, not a stray key
  if (maxTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(maxTokens);
  return env;
}

function thinkingFor(think) {
  return think ? { type: 'adaptive' } : { type: 'disabled' };
}

// ---------- Warm process ----------
// Starting Claude Code takes a second or two, so one process is kept parked and ready.
// Each question claims it, and a fresh one is parked straight away for the next question.
const pools = {
  answer: { spare: null, key: null, starting: null, failedAt: 0 },
  router: { spare: null, key: null, starting: null, failedAt: 0 },
};
let prewarmBroken = false;

function baseOptions(think) {
  return {
    systemPrompt: BASE_SYSTEM,
    tools: [],
    maxTurns: 1,
    includePartialMessages: true,
    settingSources: [],
    persistSession: false,
    permissionMode: 'dontAsk',
    thinking: thinkingFor(think),
    env: sdkEnv(),
  };
}

function poolOptions(name, think) {
  if (name === 'router') return { ...baseOptions(false), systemPrompt: ROUTER_SYSTEM, includePartialMessages: false };
  return baseOptions(think);
}

async function prewarmPool(name, think = false) {
  if (process.env.MARGIN_DEMO || prewarmBroken) return;
  const pool = pools[name];
  const key = name === 'router' ? 'router' : String(!!think);
  if (pool.spare && pool.key === key) return;
  if (pool.starting) return pool.starting;
  if (Date.now() - pool.failedAt < 60000) return;
  if (pool.spare) { try { pool.spare.close(); } catch { /* ignore */ } pool.spare = null; }
  pool.starting = (async () => {
    try {
      const { prewarm } = await sdk();
      if (typeof prewarm !== 'function') { prewarmBroken = true; return; }
      const spare = await prewarm({ options: poolOptions(name, think) });
      pool.spare = spare;
      pool.key = key;
      spare.exited.then(() => { if (pool.spare === spare) pool.spare = null; }).catch(() => {});
    } catch {
      pool.failedAt = Date.now();
    } finally {
      pool.starting = null;
    }
  })();
  return pool.starting;
}

function takePool(name, think = false) {
  const pool = pools[name];
  const key = name === 'router' ? 'router' : String(!!think);
  const spare = pool.spare && pool.key === key ? pool.spare : null;
  if (spare) pool.spare = null;
  return spare;
}

// Close the waiting Claude processes (when Margin hasn't been used for a while)
function dropSpares() {
  for (const pool of Object.values(pools)) {
    if (pool.spare) { try { pool.spare.close(); } catch { /* ignore */ } pool.spare = null; }
  }
}

// Kept for main.js: warm up the answering process (and the router when Auto is on)
async function prewarmSpare(think, withRouter) {
  await prewarmPool('answer', think);
  if (withRouter) await prewarmPool('router');
}

async function streamQuery(q, { signal, onDelta }) {
  const onAbort = () => { try { q.close(); } catch { /* ignore */ } };
  signal?.addEventListener('abort', onAbort);
  let full = '';
  try {
    for await (const msg of q) {
      if (signal?.aborted) throw new Error('aborted');
      if (msg.type === 'stream_event') {
        const ev = msg.event;
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          full += ev.delta.text;
          onDelta?.(ev.delta.text);
        }
      } else if (msg.type === 'result') {
        if (msg.is_error || msg.subtype !== 'success') {
          throw new Error(msg.result || `Claude stopped early (${msg.subtype})`);
        }
        if (!full && msg.result) { full = msg.result; onDelta?.(msg.result); }
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  if (signal?.aborted) throw new Error('aborted');
  return full;
}

// content: a string, or an array of Messages API content blocks (text, document, image)
async function viaSubscription({ system, history = [], content, model, signal, onDelta, maxTokens, think = false }) {
  const { query } = await sdk();

  // The SDK takes one user turn per call, so earlier turns ride along inside it.
  const earlier = trimHistory(history);
  const preface = earlier.length
    ? `<earlier_conversation>\n${earlier.map((m) => `${m.role === 'user' ? 'Student' : 'You'}: ${m.content}`).join('\n\n')}\n</earlier_conversation>\n\nStudent's new message:\n`
    : '';
  const makePrompt = () => {
    if (typeof content === 'string') return preface + content;
    const blocks = preface ? [{ type: 'text', text: preface }, ...content] : content;
    return (async function* () {
      yield { type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null };
    })();
  };
  const sdkModel = MODELS[model]?.sdk || 'sonnet';
  const isLecture = typeof system === 'object';

  // Fast path: claim the warm process (lecture questions, quizzes and plans)
  if (isLecture && !maxTokens) {
    const spare = takePool('answer', think);
    setImmediate(() => prewarmPool('answer', think)); // park the next one
    if (spare) {
      const q = spare.claim({ prompt: makePrompt(), options: { cwd: os.tmpdir(), model: sdkModel, appendSystemPrompt: system.context } });
      let usable = true;
      try { await spare.claimed; } catch (e) { usable = String(e?.message || e).startsWith('option_not_applied'); if (process.env.MARGIN_DEBUG) console.log('claim refused:', e?.message); }
      if (process.env.MARGIN_DEBUG) console.log('answering from warm process:', usable);
      if (usable) return streamQuery(q, { signal, onDelta });
      try { q.close(); } catch { /* ignore */ }
    }
  }

  // Cold start
  const systemPrompt = isLecture ? `${system.base}\n\n${system.context}` : system;
  const q = query({
    prompt: makePrompt(),
    options: {
      ...baseOptions(think),
      systemPrompt,
      model: sdkModel,
      cwd: os.tmpdir(),
      env: sdkEnv(maxTokens),
    },
  });
  return streamQuery(q, { signal, onDelta });
}

async function viaApiKey({ system, history = [], content, model, apiKey, signal, onDelta, maxTokens, think = false, lean = false, kind, onUsage }) {
  if (!apiKey) throw new Error('No API key set. Add one in Settings.');
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey });
  // Answers are meant to be concise; a tighter cap keeps a runaway answer from costing much
  if (!maxTokens) maxTokens = kind === 'ask' ? (lean ? 1200 : 4096) : 4096;
  const earlier = trimHistory(history, lean);
  // Cache the conversation so far too: on the next question it's read from cache at a fraction of the price
  if (earlier.length) {
    const last = earlier[earlier.length - 1];
    earlier[earlier.length - 1] = { role: last.role, content: [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } }] };
  }
  const messages = [...earlier, { role: 'user', content }];
  const stream = client.messages.stream(
    {
      model: MODELS[model]?.api || MODELS.sonnet.api,
      max_tokens: maxTokens,
      ...(think ? { thinking: { type: 'adaptive' } } : {}),
      system: typeof system === 'object'
        ? [{ type: 'text', text: system.base }, { type: 'text', text: system.context, cache_control: { type: 'ephemeral' } }]
        : [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages,
    },
    { signal },
  );
  let full = '';
  stream.on('text', (t) => { full += t; onDelta?.(t); });
  const final = await stream.finalMessage();
  if (final?.usage) onUsage?.(final.usage);
  return full;
}

async function callClaude(opts) {
  const question = opts.questionText ?? (typeof opts.content === 'string' ? opts.content : '');
  opts = { ...opts, model: await resolveModel(opts, question) };
  opts.onModel?.(opts.model);
  if (process.env.MARGIN_DEBUG) {
    const c = opts.content;
    console.log('[margin] ask', opts.kind, opts.model, typeof c === 'string' ? JSON.stringify(c.slice(0, 200)) : JSON.stringify(c.map((b) => (b.type === 'text' ? { text: b.text.slice(0, 200) } : { type: b.type }))));
  }
  if (process.env.MARGIN_DEMO) return demo(opts);
  return opts.provider === 'apikey' ? viaApiKey(opts) : viaSubscription(opts);
}

// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------

const LENGTH_NOTES = {
  brief: '[Answer briefly: about 100–200 words, 30–60 seconds of reading. Give the core answer and the one or two points that matter most; leave out side details, extra examples and tables unless the question asks for them. No closing summary.]',
  full: '[The student asked for the full answer: be thorough and complete, covering the mechanism, details and connections that matter.]',
};

function ask({ provider, model, apiKey, system, history, question, images, slideNote, depth, signal, onDelta, think, onModel, lean, onUsage }) {
  const notes = [slideNote, LENGTH_NOTES[depth] || LENGTH_NOTES.brief].filter(Boolean).join('\n');
  const text = `${notes}\n\n${question}`;
  const content = images?.length
    ? [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text }]
    : text;
  return callClaude({ provider, model, apiKey, system, history, content, questionText: question, signal, onDelta, think, onModel, lean, onUsage, kind: 'ask' });
}

// One-time full read of a deck. pdfBase64 is the PDF file.
function deepRead({ provider, model, apiKey, pdfBase64, title, signal, onDelta, lean, onUsage }) {
  return callClaude({
    provider, model, apiKey, signal, onDelta, lean, onUsage, kind: 'deep',
    system: DEEP_READ_SYSTEM,
    maxTokens: 48000,
    content: [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 }, title },
      { type: 'text', text: DEEP_READ_PROMPT },
    ],
  });
}

function parseQuiz(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('The quiz came back in a format Margin could not read. Try again.');
  const data = JSON.parse(text.slice(start, end + 1));
  const questions = (data.questions || []).filter(
    (q) => q && q.q && Array.isArray(q.options) && q.options.length >= 2 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length,
  );
  if (!questions.length) throw new Error('The quiz came back empty. Try again.');
  return { title: data.title || 'Quiz', questions };
}

async function quiz({ provider, model, apiKey, system, history, count, focus, signal, think, lean, onUsage }) {
  const text = await callClaude({
    provider, model, apiKey, system, history, signal, think, lean, onUsage, kind: 'quiz',
    content: QUIZ_INSTRUCTIONS(count, focus),
  });
  return parseQuiz(text);
}

async function cards({ provider, model, apiKey, system, signal, think, lean, onUsage, question, answer, sections, existing, images }) {
  const text = await callClaude({
    provider, model, apiKey, system, history: [], signal, think, lean, onUsage, kind: 'cards',
    content: CARDS_INSTRUCTIONS({ question, answer, sections, existing, images }),
  });
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude didn’t return any cards. Try again.');
  const data = JSON.parse(text.slice(start, end + 1));
  return Array.isArray(data.cards) ? data.cards : [];
}

function friendlyError(err, provider) {
  const msg = String(err?.message || err);
  if (/abort/i.test(msg)) return null;
  if (provider === 'subscription' && /login|auth|credential|401|not logged|invalid api key/i.test(msg)) {
    return 'Margin could not sign in with your Claude subscription. Open Terminal, run `claude`, and use /login once. Then try again.';
  }
  if (provider === 'apikey') {
    if (/credit balance|insufficient.*credit|billing/i.test(msg)) return 'Your Anthropic account is out of credits. Add some at platform.claude.com → Settings → Billing, then try again.';
    if (/401|invalid x-api-key|invalid api key|authentication_error/i.test(msg)) return 'That API key isn’t valid. Check it in Settings, or create a new one at platform.claude.com → Settings → API keys.';
    if (/403|permission/i.test(msg)) return 'This API key doesn’t have permission to use Claude. Create a new key at platform.claude.com → Settings → API keys.';
    if (/429|rate.?limit/i.test(msg)) return 'Claude is getting too many requests from this API key right now. Wait a moment and try again.';
    if (/No API key set/i.test(msg)) return 'Connect your Anthropic API key in Settings to start asking questions.';
  }
  if (/too large|exceeds|maximum.*pages|100 pages|request_too_large|413/i.test(msg)) {
    return 'This PDF is too big for Claude to read in one go (the limit is about 100 pages / 32 MB). Try splitting it.';
  }
  return msg;
}

// ---------------------------------------------------------------------------
// MARGIN_DEMO=1 npm start: canned responses, for working on the UI without using Claude
// ---------------------------------------------------------------------------
async function demo({ kind, signal, onDelta }) {
  const texts = {
    ask: `<lec>**Epigenetics** is the study of heritable changes in gene expression that happen *without* any change to the DNA sequence itself.</lec> <add>Think of the genome as a cookbook: epigenetic marks are the sticky notes and folded corners that decide which recipes get used, while the recipes stay word-for-word the same.</add>

Your lecture focuses on two main layers:

- <lec>**DNA methylation**: a methyl group added to cytosine in CpG sites, usually silencing nearby genes.</lec> <add>Prerequisite: a *CpG site* is just a C followed by a G on the same strand; clusters of these near promoters are called CpG islands.</add>
- <lec>**Histone modifications**: acetylation, methylation and other marks on histone tails that open or close chromatin.</lec> <add>Acetylation neutralises the positive charge on lysines, so DNA binds the histones less tightly and becomes easier to transcribe.</add>

<add>A handy rule for exams: acetylation is almost always activating, while histone methylation depends on *which* lysine is marked.</add>`,
    deep: Array.from({ length: 12 }, (_, i) => `--- Slide ${i + 1} ---\nDemo slide text ${i + 1}\nFigure: A labelled diagram.\n`).join('\n'),
    cards: JSON.stringify({ cards: [
      { type: 'basic', front: 'What does histone acetylation do to chromatin?', back: 'Opens it, activating transcription', why: 'Neutralises lysine charges so DNA binds less tightly', image: '', section: 'Histone Modifications', hide_heading: false },
      { type: 'cloze', text: 'In mammals, DNA methylation usually occurs at {{c1::CpG sites}}, often near {{c2::promoters}}', why: '', image: '', section: '', hide_heading: false },
      { type: 'reversible', front: 'Epigenetics', back: 'Heritable changes in gene expression without DNA sequence change', why: '', image: '', section: '', hide_heading: false },
    ] }),
    quiz: JSON.stringify({
      title: 'Epigenetics check',
      questions: [
        { q: 'What does epigenetics study?', options: ['Changes to the DNA sequence', 'Heritable changes in gene expression without sequence change', 'Protein folding', 'Mutations in histone genes'], answer: 1, explanation: '<lec>Epigenetics covers heritable expression changes that leave the DNA sequence untouched.</lec> <add>Mutations change the sequence, so they are genetics, not epigenetics.</add>' },
        { q: 'Histone acetylation usually…', options: ['Silences genes', 'Opens chromatin and activates transcription', 'Methylates cytosine', 'Has no effect'], answer: 1, explanation: '<lec>Acetylation loosens chromatin.</lec> <add>It neutralises lysine charges so DNA is bound less tightly.</add>' },
        { q: 'Where is DNA methylation most often found?', options: ['CpG sites', 'TATA boxes', 'Telomeres only', 'Introns only'], answer: 0, explanation: '<lec>Methyl groups are added to cytosines in CpG sites.</lec>' },
      ],
    }),
  };
  const text = texts[kind] || texts.ask;
  if (kind === 'quiz' || kind === 'cards') { await new Promise((r) => setTimeout(r, 900)); return text; }
  if (process.env.MARGIN_DEMO_WAIT) await new Promise((r) => setTimeout(r, Number(process.env.MARGIN_DEMO_WAIT)));
  for (const piece of text.match(/[\s\S]{1,6}/g)) {
    if (signal?.aborted) throw new Error('aborted');
    onDelta?.(piece);
    await new Promise((r) => setTimeout(r, kind === 'deep' ? 4 : 18));
  }
  return text;
}

module.exports = { ask, deepRead, quiz, cards, buildSystemPrompt, friendlyError, prewarmSpare, dropSpares, pickModel, MODELS };
