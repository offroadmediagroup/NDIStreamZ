// Syntax-check every JS file (no Electron needed).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
for (const f of [...walk('src'), ...walk('scripts'), ...walk('test')]) {
  execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
}
console.log('syntax ok');
