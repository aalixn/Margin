// Pauses the lecture you're watching while the quick-ask bar is open, and plays it again when it closes.
// Only touches what was actually playing: videos in browser tabs (Safari, Chrome, Arc, Brave, Edge),
// QuickTime Player and VLC are paused directly; IINA has no scripting, so it gets the play/pause key,
// and only when it looks busy playing. macOS asks once per app for permission to control it.
const { execFile } = require('child_process');

const osa = (args) => new Promise((resolve) => {
  execFile('osascript', args, { timeout: 3000 }, (err, out) => resolve(err ? null : String(out).trim()));
});

// Single quotes only: these go inside an AppleScript string
const PAUSE_JS = "(function(){var n=0;document.querySelectorAll('video,audio').forEach(function(v){if(!v.paused&&!v.ended){v.pause();v.setAttribute('data-margin-paused','1');n++}});return n})()";
const PLAY_JS = "(function(){var n=0;document.querySelectorAll('[data-margin-paused]').forEach(function(v){v.removeAttribute('data-margin-paused');v.play();n++});return n})()";

const CHROMIUM = ['Google Chrome', 'Arc', 'Brave Browser', 'Microsoft Edge', 'Chromium'];

function chromiumScript(app, js) {
  return `tell application "${app}"
  set total to 0
  repeat with w in windows
    try
      set r to execute (active tab of w) javascript "${js}"
      if r is not missing value then set total to total + (r as integer)
    end try
  end repeat
  return total
end tell`;
}

function safariScript(js) {
  return `tell application "Safari"
  set total to 0
  repeat with w in windows
    try
      set r to do JavaScript "${js}" in current tab of w
      if r is not missing value then set total to total + (r as integer)
    end try
  end repeat
  return total
end tell`;
}

const QT_PAUSE = `tell application "QuickTime Player"
  set names to {}
  repeat with d in documents
    if playing of d then
      pause d
      set end of names to name of d
    end if
  end repeat
  set AppleScript's text item delimiters to linefeed
  return names as text
end tell`;

const qtPlay = (names) => `tell application "QuickTime Player"
  repeat with n in {${names.map((n) => JSON.stringify(n)).join(', ')}}
    try
      play document (n as text)
    end try
  end repeat
end tell`;

const VLC_PAUSE = `tell application "VLC"
  if playing then
    play
    return 1
  end if
  return 0
end tell`;
const VLC_PLAY = `tell application "VLC"
  if not playing then play
end tell`;

// The play/pause media key (used for IINA)
const MEDIA_KEY = `ObjC.import('AppKit');
function k(down){var e=$.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14,$.NSMakePoint(0,0),down?0xa00:0xb00,0,0,null,8,(16<<16)|((down?0xa:0xb)<<8),-1);$.CGEventPost(0,e.CGEvent);}
k(true);k(false);`;

// Names of running apps, with how busy each is (for IINA's "is it playing?" guess)
function runningApps() {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', '%cpu=,comm='], { timeout: 2000 }, (err, out) => {
      const apps = new Map();
      if (!err) for (const line of String(out).split('\n')) {
        const m = line.match(/^\s*([\d.]+)\s+.*\/([^/]+)\.app\/Contents\/MacOS\//);
        if (m && !apps.has(m[2])) apps.set(m[2], parseFloat(m[1]));
      }
      resolve(apps);
    });
  });
}

class LecturePauser {
  constructor() { this.paused = []; this.busy = null; }

  // Returns the names of the apps it paused ([] if nothing was playing)
  async pause() {
    if (process.platform !== 'darwin') return [];
    if (this.busy) await this.busy;
    if (this.paused.length) return this.paused.map((p) => p.app);
    this.busy = (async () => {
      const apps = await runningApps();
      const jobs = [];
      for (const app of CHROMIUM) if (apps.has(app)) jobs.push(osa(['-e', chromiumScript(app, PAUSE_JS)]).then((r) => +r > 0 && { app, kind: 'browser' }));
      if (apps.has('Safari')) jobs.push(osa(['-e', safariScript(PAUSE_JS)]).then((r) => +r > 0 && { app: 'Safari', kind: 'browser' }));
      if (apps.has('QuickTime Player')) jobs.push(osa(['-e', QT_PAUSE]).then((r) => r && { app: 'QuickTime Player', kind: 'qt', names: r.split('\n') }));
      if (apps.has('VLC')) jobs.push(osa(['-e', VLC_PAUSE]).then((r) => r === '1' && { app: 'VLC', kind: 'vlc' }));
      if (apps.has('IINA') && apps.get('IINA') > 3) jobs.push(osa(['-l', 'JavaScript', '-e', MEDIA_KEY]).then((r) => r !== null && { app: 'IINA', kind: 'key' }));
      this.paused = (await Promise.all(jobs)).filter(Boolean);
    })();
    await this.busy;
    this.busy = null;
    return this.paused.map((p) => p.app);
  }

  async resume() {
    if (this.busy) await this.busy;
    const list = this.paused;
    this.paused = [];
    await Promise.all(list.map((p) => {
      if (p.kind === 'browser') return osa(['-e', p.app === 'Safari' ? safariScript(PLAY_JS) : chromiumScript(p.app, PLAY_JS)]);
      if (p.kind === 'qt') return osa(['-e', qtPlay(p.names)]);
      if (p.kind === 'vlc') return osa(['-e', VLC_PLAY]);
      return osa(['-l', 'JavaScript', '-e', MEDIA_KEY]);
    }));
  }
}

module.exports = { LecturePauser };
