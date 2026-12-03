// Entry point of the installed Margin.app.
// If the project folder it was installed from still exists, run the code from there,
// so changes to ~/Projects/margin show up the next time you open the app, with no rebuild.
// Otherwise fall back to the copy bundled inside the app.
const fs = require('fs');
const path = require('path');

let entry = path.join(__dirname, 'main.js');
try {
  const source = require('./package.json').marginSource;
  const live = source && path.join(source, 'main.js');
  if (live && fs.existsSync(live) && fs.existsSync(path.join(source, 'node_modules'))) entry = live;
} catch { /* use the bundled copy */ }

require(entry);
