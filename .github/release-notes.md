## What's new in 1.5.0

- **Update notices:** Margin tells you when a newer version is out on GitHub.
- **Check online:** ask Margin to "check online" or "look it up" and it searches the web for that answer, linking its sources.
- **Follow-ups in the quick-ask bar** carry on the conversation; ⌘N starts a new one.

## New in 1.4.1

- **Open in the background:** Margin can start with just the quick-ask shortcut ready; click Margin in the Dock for the full window (Settings).
- The quick-ask bar now says **Media paused** while it has paused your video.

## New in 1.4.0

- **The lecture pauses while you ask.** Opening the quick-ask bar pauses the video you're watching (in Safari, Chrome, Arc, Brave, Edge, QuickTime, VLC or IINA) and plays it again when you close the bar. Turn it off in Settings.
- **Flip back through earlier answers** in the quick-ask bar with ‹ › (or ← → when the box is empty).
- **Simpler · Go deeper · Example** under each answer in the quick-ask bar.

## New in 1.3.0

- **Margin checks which slide you're on when you ask.** Each question (in the main window or the quick-ask bar) reads your screen once, on your Mac, and jumps to that slide, switching lecture if needed. If it can't tell, it sends Claude a screenshot so "this slide" still works. Choose **Off / When I ask / Auto-follow** in Settings.
- **Smaller download:** about 130 MB of unused files trimmed from the app.
- Auto-follow uses a lighter text reader.

## New in 1.2.2

- **Auto-follow reads the screen more sharply**, so it keeps up with lectures playing in a small window.
- **Clearer message when macOS blocks your slides folder** (this can happen after updating): it tells you which setting to turn on instead of showing a raw error.

## New in 1.2.1

- **Fixed:** items in the ⋯ menu (Show slides in Finder, New chat, Focus mode, Search, Delete this chat) didn't respond to clicks.
- **Hide the lecture list on its own:** click the sidebar icon or press ⌘\\. Focus mode (⌘.) no longer shows a label at the top.

## New in 1.2.0

- **Shorter answers first:** about a minute of reading. **More detail** gives the full answer with a stronger model.
- **Chats per lecture:** ⌘N starts a fresh chat; earlier ones stay in the **Chat ▾** menu.
- **Search everything (⌘⇧F):** every chat and every slide, across all your courses.
- **Show me where:** jump from an answer to the slides it came from, or click any lecture sentence.
- **Highlight to ask:** select part of an answer to ask about it, simplify it, or quiz yourself on it.
- **A Quiz tab:** one question at a time, an "I don't know" option, past scores, and a retry of what you missed.
- **A better slides panel:** drag it wider for a grid or a big view of the current slide; close it with ×.
- **Study progress rings** beside each lecture, **Read aloud** with your Mac's voices, and **Focus mode** (⌘.).
- **A simpler layout** with smoother animations.
- **Easier on your battery:** auto-follow slows down when nothing changes and pauses when your Mac is locked.

## Download

- **Apple Silicon Macs (M1 and newer):** `Margin-…-arm64.dmg`
- **Intel Macs:** `Margin-…-x64.dmg`

Not sure which you have? Apple menu → About This Mac. "Chip: Apple M…" means Apple Silicon.

## Install

1. Open the .dmg and drag **Margin** into **Applications**.
2. Open Margin. macOS will say it can't verify the developer (Margin isn't notarized by Apple). Click **Done**.
3. Go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Margin. You only need to do this once.

## Connect Claude

Margin uses **your own Anthropic API key**, billed to your own account. Any Claude account works (Free, Pro or Max).

1. Sign in at [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys) and click **Create key**.
2. Add a few dollars of credit under [Billing](https://platform.claude.com/settings/billing) if your account has none. Max plans include monthly API credits.
3. In Margin, open **Settings**, paste the key and click **Save & test**.

Margin is built to keep token use low: Haiku by default, slides and conversation cached between questions, short answers unless you ask for more, and full reads (figures + handwriting) only when you click for them. Settings shows how many tokens you've used this month.

## Advanced: use your Claude subscription instead

Have a **Pro or Max** plan (or higher)? You can skip the API key and build **Margin-solo**, the personal edition, which runs on your own Claude subscription through Anthropic's Claude Code. The free plan doesn't include Claude Code, so it can't use this.

Paste this into Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/aalixn/Margin/main/setup.sh | bash
```

The setup checks for git, Node.js and Claude Code, offers to install anything that's missing, and makes sure you're signed in to Claude Code (you type `/login` and sign in through Anthropic in your browser, so Margin never sees your password). Then it builds **Margin-solo** on your Mac and puts it in **Applications → Margin-solo**, next to this download. Because you build it yourself, there's no "unverified developer" step.

To update Margin-solo later: `cd ~/Margin && git pull`, then quit and reopen it.

Why isn't this the download? Anthropic's terms don't allow apps given to other people to sign them in with Claude plans, so the download uses API keys. Margin-solo is you setting up Claude Code for yourself and building your own copy. See [Claude Code's legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).
