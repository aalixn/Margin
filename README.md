<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo-light.png" alt="Margin" width="360">
  </picture>
</p>

<p align="center"><b>Ask questions about your lecture slides while you study.</b><br>
Your slides come first, and Claude fills in the gaps.</p>

<p align="center"><a href="https://github.com/aalixn/Margin/releases/latest">Download for Mac</a></p>

---

Margin is a Mac app for any course that has lecture slides. Point it at a folder of PDFs, pick a lecture, and ask questions about it.

Answers are colour-coded so you always know where the information came from:

- **Plain text** comes from your slides.
- **Green text** is extra context Claude adds: background, clearer explanations and examples.

## Features

- **Short answers first:** about a minute of reading. **More detail** gives the full answer with a stronger model.
- **Chats per lecture** (⌘N for a new one) and **search** across every chat and slide (⌘⇧F).
- **Quick ask (⌥ Space):** ask from anywhere, even over a full-screen lecture video. The lecture pauses while the bar is open, and you can flip back through earlier answers.
- **Ask about your screen:** drag a box around a diagram or equation and ask about it.
- **Dictation:** ask out loud with macOS dictation.
- **Slides beside the chat:** drag the panel wider for a grid or a big view of the current slide. Click a slide to ask about it.
- **Knows which slide you're on:** when you ask, Margin reads your screen once (on your Mac) and jumps to the slide you're looking at, in your notes app or a lecture recording, even if it's from another lecture. Prefer it hands-free? Switch to **auto-follow** in Settings.
- **Show me where:** jump from an answer to the slides it came from.
- **Highlight to ask:** select part of an answer to ask about just that.
- **Read aloud** with your Mac's voices, and **focus mode** (⌘.) to hide the side panels.
- **Full reads:** Claude reads every figure, diagram and handwritten note on a deck once, and remembers it.
- **Exam scope:** ask across every lecture that's on your next exam. Hide the ones that aren't.
- **Quiz tab:** one question at a time with explanations, an "I don't know" option, past scores, and a retry of what you missed. A ring beside each lecture shows how much you've studied it.
- **Exam countdown** with a daily study plan.
- **Light and dark themes**, six fonts and three text sizes.

## Install

1. Download the latest **.dmg** from [Releases](https://github.com/aalixn/Margin/releases/latest): `arm64` for Apple Silicon Macs (M1 and newer), `x64` for Intel Macs.
2. Open it and drag **Margin** into **Applications**.
3. Open Margin. macOS will say it can't verify the developer, because Margin isn't notarized by Apple. Click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**. You only need to do this once.
4. Choose your courses folder, then add your API key (below).

### Connect Claude

The download uses **your own Anthropic API key**, so usage is billed to your account. Any Claude account can make one.

1. Create a key at [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys).
2. Add a few dollars of credit under [Billing](https://platform.claude.com/settings/billing) if you have none.
3. In Margin, open **Settings**, paste the key and click **Save & test**.

Margin is built to keep costs low. It uses Haiku by default, caches your slides between questions, and keeps answers short unless you ask for more. Settings shows how many tokens you've used this month.

## Set up your folder

Make one folder with a subfolder for each course. Number your lecture PDFs so they sort in order:

```
Courses/
├── Intro to Psychology - PSY101/
│   ├── 1 - What Is Psychology.pdf
│   ├── 2 - Research Methods.pdf
│   └── 3 - The Brain (annotated).pdf
└── Calculus I - MATH120/
    └── …
```

- A folder named `Intro to Psychology - PSY101` shows up as "Intro to Psychology · PSY101".
- If you annotate your slides, keep the annotated copy next to the original with `(annotated)` or `(notes)` in its name, or put annotated exports in an `Annotated` subfolder. Margin matches them to the lecture with the same number and reads your handwriting too.
- Other PDFs in a course folder appear under "Other PDFs".
- New PDFs show up automatically, including ones synced through iCloud.

## Use your Claude subscription instead (advanced)

If you have a Claude plan that includes Claude Code (Pro, Max or higher), you can build your own copy, **Margin-solo**, that runs on your subscription instead of an API key. Paste this into Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/aalixn/Margin/main/setup.sh | bash
```

It checks for git, Node.js and Claude Code, offers to install anything missing, signs you in through Anthropic, and puts **Margin-solo** in your Applications folder. To update later, run `git pull` in `~/Margin` and reopen the app.

Why isn't this the main download? Anthropic's terms don't allow apps given to other people to sign them in with Claude plans. Building it yourself means you're using Claude Code on your own account. See [Claude Code's legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).

## Privacy

Everything stays on your Mac, in `~/Library/Application Support/`. Your API key is encrypted with macOS's secure storage and only ever sent to Anthropic. Questions and slides go to Claude only when you ask something.

## Development

```sh
git clone https://github.com/aalixn/Margin
cd Margin
npm install
MARGIN_DEMO=1 npm start   # sample answers, no Claude calls
```

`npm run dist:public` builds the installers. Pushing a tag like `v1.2.0` makes GitHub build them and attach them to a release.

## License

MIT
