// Keeping Margin up to date.
// Personal edition (runs its code from your project folder): pulls new versions from GitHub by itself
// and installs any new packages; the update takes effect the next time Margin opens.
// Public download: checks GitHub for a newer release and lets you know.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const REPO = 'aalixn/Margin';

function run(cmd, args, cwd, timeout = 60000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out, errOut) => {
      resolve({ ok: !err, out: String(out || '').trim(), err: String(errOut || err?.message || '').trim() });
    });
  });
}

const newer = (a, b) => {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

const deps = (dir) => {
  try { const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); return JSON.stringify([p.dependencies, p.devDependencies]); } catch { return ''; }
};
const version = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch { return null; } };

// Returns { updated: version } | { blocked: [files] } | null (nothing new or couldn't check)
async function updateProjectFolder(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) return null;
  const git = (...args) => run('/usr/bin/git', args, dir);
  if (!(await git('fetch', '--quiet', 'origin', 'main')).ok) return null;
  const behind = await git('rev-list', '--count', 'HEAD..origin/main');
  if (!behind.ok || behind.out === '0') return null;
  // Your own edits are never touched: if any file other than package-lock.json is changed, don't update
  const changed = (await git('diff', '--name-only', 'HEAD')).out.split('\n').map((l) => l.trim()).filter(Boolean);
  // (A file that already matches the new version, e.g. copied in by hand, doesn't count as an edit.)
  const blocking = [];
  for (const f of changed) {
    if (f !== 'package-lock.json' && !(await git('diff', '--quiet', 'origin/main', '--', f)).ok) blocking.push(f);
  }
  // New files of the update that are already here untracked (copied in by hand) block a merge too
  const incoming = new Set((await git('diff', '--name-only', 'HEAD', 'origin/main')).out.split('\n').filter(Boolean));
  const untracked = (await git('ls-files', '--others', '--exclude-standard')).out.split('\n').filter((f) => incoming.has(f));
  const sameAsNew = [];
  for (const f of untracked) {
    const [here, there] = await Promise.all([git('hash-object', '--', f), git('rev-parse', `origin/main:${f}`)]);
    if (here.ok && here.out === there.out) sameAsNew.push(f); else blocking.push(f);
  }
  if (blocking.length) return { blocked: blocking };
  for (const f of sameAsNew) fs.rmSync(path.join(dir, f), { force: true });
  const before = deps(dir);
  if (changed.length) await git('checkout', '--', ...changed); // package-lock.json: npm rewrites it anyway
  if (!(await git('merge', '--ff-only', '--quiet', 'origin/main')).ok) return null;
  if (deps(dir) !== before) {
    // Through a login shell, so npm is found wherever it's installed (Homebrew, nvm…)
    await run('/bin/zsh', ['-lic', 'npm install --no-audit --no-fund --loglevel=error'], dir, 10 * 60 * 1000);
  }
  return { updated: version(dir) };
}

// The newest public release, if it's newer than this one: { version, url }
async function newerRelease(current, fetchFn) {
  try {
    const res = await fetchFn(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null;
    const r = await res.json();
    return r?.tag_name && newer(r.tag_name, current) ? { version: r.tag_name.replace(/^v/, ''), url: r.html_url } : null;
  } catch { return null; }
}

module.exports = { updateProjectFolder, newerRelease, newer };
