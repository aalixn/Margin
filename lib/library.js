// Scans the courses folder: one subfolder per course, lecture PDFs at the top of each course folder.
// "12 - Epigenetics.pdf" is lecture 12. Copies like "(annotated)", "(notes)" or "- Notes" are paired with
// the clean slides of the same number. An optional "Annotated", "Notes" or "Noteful" subfolder can hold annotated exports too.
const fs = require('fs');
const path = require('path');

const LECTURE_RE = /^(\d+)\s*-\s*(.+?)\s*\.pdf$/i;
const VARIANT_RE = /\s*(\((annotated|notes|extended)\)|[-–]\s*notes|\bext\b)\s*/gi;
const NOTEFUL_DIR_RE = /^(noteful|notes|annotated|annotations)$/i;

function isHidden(name) {
  return name.startsWith('.') || name.startsWith('_');
}

function cleanTitle(raw) {
  const isVariant = /\((annotated|notes)\)|[-–]\s*notes\b/i.test(raw);
  const title = raw.replace(VARIANT_RE, ' ').replace(/\s+/g, ' ').trim();
  return { title, isVariant };
}

function listPdfs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.pdf$/i.test(e.name) && !isHidden(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function scanCourse(root, courseName) {
  const dir = path.join(root, courseName);
  const groups = new Map(); // key: number -> { number, title, slidesPath, annotatedPath }
  const other = [];

  const addFile = (name, fullPath, fromNoteful) => {
    const m = name.match(LECTURE_RE);
    if (!m) {
      if (!fromNoteful) other.push({ id: fullPath, number: null, title: name.replace(/\.pdf$/i, ''), slidesPath: fullPath, annotatedPath: null });
      return;
    }
    const number = parseInt(m[1], 10);
    const { title, isVariant } = cleanTitle(m[2]);
    const g = groups.get(number) || { number, title, slidesPath: null, annotatedPath: null };
    if (isVariant || fromNoteful) {
      g.annotatedPath = g.annotatedPath || fullPath;
    } else {
      g.slidesPath = fullPath;
      g.title = title;
    }
    groups.set(number, g);
  };

  for (const name of listPdfs(dir)) addFile(name, path.join(dir, name), false);

  // Optional annotated-exports folder inside the course
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && NOTEFUL_DIR_RE.test(e.name)) {
        const nd = path.join(dir, e.name);
        for (const name of listPdfs(nd)) addFile(name, path.join(nd, name), true);
      }
    }
  } catch { /* ignore */ }

  const lectures = [...groups.values()]
    .map((g) => ({
      id: g.slidesPath || g.annotatedPath,
      number: g.number,
      title: g.title,
      slidesPath: g.slidesPath || g.annotatedPath,
      annotatedPath: g.annotatedPath,
    }))
    .sort((a, b) => a.number - b.number);

  other.sort((a, b) => a.title.localeCompare(b.title));
  return { name: courseName, path: dir, lectures, other };
}

function scanLibrary(root) {
  if (!root || !fs.existsSync(root)) return { root, courses: [], error: 'Folder not found' };
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') {
      // macOS blocks the folder until the app is allowed in Privacy & Security (often after a reinstall)
      const where = root.includes('Mobile Documents') ? 'iCloud Drive' : 'that folder';
      throw new Error(`Margin isn't allowed to open your ${path.basename(root)} folder right now. Open System Settings → Privacy & Security → Files & Folders, find Margin and turn on ${where} (or add Margin under Full Disk Access). Then quit Margin (⌘Q) and reopen it.`);
    }
    throw e;
  }
  const courses = entries
    .filter((e) => e.isDirectory() && !isHidden(e.name))
    .map((e) => scanCourse(root, e.name))
    .filter((c) => c.lectures.length || c.other.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { root, courses };
}

module.exports = { scanLibrary, scanCourse, cleanTitle };
