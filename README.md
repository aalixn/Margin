# Margin

Ask questions about your lecture slides while you study. Your slides are the source of truth, and Claude fills in the rest.

Every answer is colour-coded:

- **Plain text** is content from your lecture slides
- **Green, softly highlighted text** is what the AI adds on top: background you're expected to know, clearer explanations, examples

Light (warm paper) and dark (deep green) themes are included. They follow your Mac's setting by default, or you can pick one with the button in the top bar.

Each lecture keeps its own conversation, so you can come back to it later.

## Download

Get the latest **Margin.dmg** from [Releases](https://github.com/aalixn/Margin/releases/latest): `arm64` for Apple Silicon Macs (M1 and newer), `x64` for Intel Macs.

1. Open the .dmg and drag **Margin** into **Applications**.
2. Open Margin. macOS will say it can't verify the developer, because Margin isn't notarized by Apple. Click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway** next to Margin. You only need to do this once.
3. Follow the two setup steps on Margin's start screen: choose your University folder, then connect your API key.

### Connecting Claude

The download uses **your own Anthropic API key**, so usage is billed to your own account. Any Claude account can make one (Free, Pro or Max):

1. Sign in at [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys) and click **Create key**.
2. Add a few dollars of credit under [Billing](https://platform.claude.com/settings/billing) if your account has none. Max plans include monthly API credits.
3. In Margin, open **Settings**, paste the key and click **Save & test**.

Margin never sees or stores your Claude password, and your key is only ever sent to Anthropic.

### Keeping token use low

API usage is paid per token, so the download is built to use as few as possible:

- **Haiku by default**, the cheapest model. **More detail** under an answer re-asks with Sonnet, then Opus, only when you want it.
- **Prompt caching:** your slides and the conversation so far are cached, so follow-up questions read them back at a fraction of the price.
- **Short answers** unless you ask for depth, and a cap on answer length.
- **Shorter history:** only the last few messages are sent with each question, with long old answers trimmed.
- **Full reads** (figures and handwriting) send the whole PDF to Claude, so they only run when you click for them.
- **A running total** of this month's tokens in Settings.

## Two ways to get Margin

| | **Download** | **Build it yourself** |
| --- | --- | --- |
| Connects to Claude with | Your own Anthropic API key (pay per use) | Your own Claude subscription, through Claude Code |
| Works with | Any Claude account (Free, Pro, Max) | Plans that include Claude Code (Pro, Max and up; not the free plan) |
| Setup | Download, drag to Applications | One command in Terminal |

## Build it yourself (uses your Claude subscription)

Paste this into Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/aalixn/Margin/main/setup.sh | bash
```

The setup walks through everything and stops to tell you exactly what to do if something's missing:

1. Checks for **git** (offers to open Apple's installer for its free Command Line Tools).
2. Checks for **Node.js 20+** (installs it with Homebrew if you have it, otherwise points you to nodejs.org).
3. Checks for **Claude Code** (offers to install it with Anthropic's official installer).
4. Checks you're **signed in** by sending Claude one tiny message. If you're not, it opens Claude Code so you can type `/login` and sign in through Anthropic in your browser. Margin never sees your password.
5. Downloads Margin to `~/Margin`, builds it as **Margin-solo**, puts it in **Applications → Margin-solo** (next to the download, if you have both) and opens it.

To update later, run `git pull` in `~/Margin`, then quit and reopen Margin. The installed app always runs the code in that folder.

This version uses **your own** Claude plan, signed in through Anthropic's own Claude Code, for your own studying. Anthropic's terms don't allow apps given to other people to sign people in with Claude plans, which is why the download uses API keys instead; see [Claude Code's legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).

If you'd rather run the steps by hand: install git, Node.js and Claude Code, run `claude` and `/login`, then:

```sh
git clone https://github.com/aalixn/Margin ~/Margin
cd ~/Margin
npm install
npm run install-app
```

To build the public installers yourself: `npm run dist:public`. Pushing a tag like `v1.0.1` makes GitHub build them and attach them to a release automatically.

## How your folder should look

```
University/
├── Biology 101 - BIOL1010/
│   ├── 1 - Intro.pdf
│   ├── 2 - Cell Structure.pdf
│   ├── 3 - Membranes (annotated).pdf
│   └── Noteful/                ← optional: annotated exports
│       └── 2 - Cell Structure.pdf
└── Chemistry - CHEM1000/
    └── …
```

- Each subfolder is a course. A name like `Biology 101 - BIOL1010` is shown as "Biology 101 · BIOL1010".
- PDFs that start with a number (`2 - Cell Structure.pdf`) are lectures, sorted by that number.
- Copies marked `(annotated)`, `(notes)` or `- Notes`, and PDFs in a `Noteful` subfolder, are matched to the lecture with the same number.
- Other PDFs at the top of a course folder appear under "Other PDFs". Files in subfolders are ignored.

## Full reads: figures and handwriting

At first Margin only reads the text on your slides. Click **Read figures & notes** on a lecture (or the "Text only" pill in the top bar), and Claude reads the whole PDF once: every slide's text, a description of each figure and diagram, and your handwriting and highlights if there's an annotated copy. This takes about a minute per lecture, runs in the background, and is saved, so it never needs doing again unless the PDF changes (for example, after you add new notes and re-export).

## Exam scope

Every course has an **Exam scope** entry at the top of its lecture list. It's a conversation that covers every lecture you haven't hidden, so hide what's not on your next exam and ask across everything that is. Answers mention which lecture something comes from.

## Quiz me

**Quiz** in the top bar, or the "Quiz me" chip, writes a multiple-choice quiz from the slides: 5 questions for a lecture, 8 for an exam scope. Each answer is checked straight away with an explanation, and at the end **Go over what I missed** asks Claude to walk you through your mistakes. Quizzes and your answers are saved with the conversation.

## Quick ask (⌥ Space)

Press **⌥ Space** anywhere, even over a full-screen lecture video, and a small ask bar drops down. It asks about whichever lecture or exam scope you last had open, streams the answer, and saves it to that conversation. Press it again or Esc to hide it. Click the shortcut in Settings to record a different one.

## Speed

In the personal edition, Margin keeps one Claude process warmed up in the background, so a question starts answering without waiting for Claude Code to launch. Settings → **Answer style** is **Fast** by default (no thinking step before answering); **Thoughtful** lets Claude think first, which is slower but better for tricky questions. Haiku is the quickest model if you want even faster answers.

## Ask about your screen

Click the 📷 button (in the main window or the ⌥ Space bar) and drag a box around anything on screen, like a diagram in the lecture video. The picture goes with your question, and Claude answers using it and your slides. You can also paste (⌘V) or drop images into the chat. Screenshots are scaled down before sending to keep them cheap. macOS asks once for **Screen Recording** permission.

## Dictation

The 🎤 button starts macOS dictation in the question box, so you can ask out loud. (Turn dictation on in System Settings → Keyboard → Dictation if it isn't already.)

## Slides and "this slide"

Click **Slides** in the top bar to show the lecture's slides beside the chat. Click a slide (or use ⌥← / ⌥→) and your questions are about that slide: "what does this graph show?" just works. Double-click a slide to see it large.

**Auto-follow** (the switch above the slides) watches your screen while you watch the lecture or flip through your notes, and moves to the slide you're looking at. It reads the screen with text recognition that runs entirely on your Mac: nothing is sent anywhere, and it doesn't use any Claude tokens. It needs the same Screen Recording permission, and you can turn it off anytime.

## Follow-ups

Every answer has **Simpler**, **Go deeper**, **Example** and **Quiz me on this** buttons underneath, so you can keep going without typing.

## New slides

Margin watches your University folder. When a new lecture PDF appears (downloaded from your course website, exported from a notes app, synced through iCloud), it shows up in the sidebar with a notice, and Margin starts reading its figures and handwriting straight away. You can turn the automatic read off in Settings.

## Exam countdown

On a course's exam scope, click **Set exam date**. The sidebar and top bar then count down the days, and **Today's study plan** asks Claude for a plan for today plus an outline for the remaining days. It's based on the lectures in scope, which ones you've fully read and asked about, and your quiz scores and misses.

## Hiding lectures

Not being tested on a lecture? Right-click it in the sidebar and choose **Hide this lecture**, or **Hide everything before lecture N**. Each course shows "N hidden · show" so you can bring them back, and "Unhide all in this course" is in the same menu.

## Fonts

Settings has six answer fonts that come with macOS (New York, San Francisco, SF Rounded, Charter, Iowan and Avenir Next), plus three text sizes.

## Shortcuts

| Key | Does |
| --- | --- |
| Enter | Ask |
| Shift+Enter | New line |
| ⌘K | Jump to the question box |
| Esc | Stop an answer |

Clicking the colour legend in the top bar turns the colour-coding on or off.

## Where things are stored

Everything stays on your Mac, in `~/Library/Application Support/margin/`:

- `settings.json` holds your settings. The API key is encrypted with macOS's secure storage.
- `conversations/` holds one file per lecture.
- `slide-cache/` holds text pulled from your PDFs, so each deck is only read once.
- `deep-reads/` holds Claude's full reads of your slides.

## Developing

`MARGIN_DEMO=1 npm start` streams a sample answer instead of calling Claude, so you can work on the UI without using up your plan.

| File | Purpose |
| --- | --- |
| `main.js` | Electron main process: window, IPC, saving conversations |
| `lib/library.js` | Scans the University folder for courses and lectures |
| `lib/slides.js` | Extracts and caches slide text |
| `lib/ai.js` | The prompt, plus the subscription and API-key connections |
| `renderer/` | The interface, colour-coding and word-by-word animation |

## Roadmap

- **Lecture mode:** a floating ask bar on a global hotkey, plus following along slide by slide
- Save answers to Obsidian, or turn them into AnkiPapers cards
- iPad access
