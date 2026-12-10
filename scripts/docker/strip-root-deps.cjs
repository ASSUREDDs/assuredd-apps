const fs = require('node:fs');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
delete pkg.dependencies;
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));

const lines = fs.readFileSync('pnpm-lock.yaml', 'utf8').split('\n');
const root = lines.indexOf('  .:');
if (root === -1) throw new Error('root importer not found in pnpm-lock.yaml');
let end = root + 1;
while (end < lines.length && lines[end].startsWith('    ')) end++;
const deps = lines.indexOf('    dependencies:', root);
if (deps !== -1 && deps < end) {
    let last = deps + 1;
    while (last < end && lines[last].startsWith('      ')) last++;
    lines.splice(deps, last - deps);
}
fs.writeFileSync('pnpm-lock.yaml', lines.join('\n'));
