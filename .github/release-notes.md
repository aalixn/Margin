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
