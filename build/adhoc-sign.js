// electron-builder afterPack hook: ad-hoc sign the app so Apple Silicon Macs will run it.
// (Without a paid Apple Developer account the app can't be notarized; people approve it once
// in System Settings → Privacy & Security → Open Anyway.)
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
