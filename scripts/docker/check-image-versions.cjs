const fs = require('node:fs');
const path = require('node:path');

const [lockfilePath, root] = process.argv.slice(2);
if (!lockfilePath || !root) {
    console.error('usage: node check-image-versions.cjs <pnpm-lock.yaml> <app root>');
    process.exit(2);
}

const lock = fs.readFileSync(lockfilePath, 'utf8').split('\n');
const allowed = new Set();
for (let i = lock.indexOf('packages:') + 1; i < lock.length && !/^\S/.test(lock[i]); i++) {
    const m = lock[i].match(/^ {2}'?(@?[^@'\s]+)@([^(':\s]+)/);
    if (m) allowed.add(`${m[1]}@${m[2]}`);
}

const visited = new Set();
const installed = new Set();

function realpath(p) {
    try {
        return fs.realpathSync(p);
    } catch {
        return null;
    }
}

function readDir(p) {
    try {
        return fs.readdirSync(p, { withFileTypes: true });
    } catch {
        return [];
    }
}

function walk(dir) {
    const real = realpath(dir);
    if (!real || visited.has(real)) return;
    visited.add(real);
    for (const entry of readDir(real)) {
        const full = path.join(real, entry.name);
        if (entry.name === 'node_modules') walkModules(full);
        else if (entry.isDirectory()) walk(full);
    }
}

function walkModules(dir) {
    for (const entry of readDir(dir)) {
        const full = path.join(dir, entry.name);
        if (entry.name === '.pnpm') walk(full);
        else if (entry.name === '.bin') continue;
        else if (entry.name.startsWith('@')) readDir(full).forEach((s) => addPackage(path.join(full, s.name)));
        else addPackage(full);
    }
}

function addPackage(dir) {
    const real = realpath(dir);
    if (!real) return;
    try {
        const { name, version } = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
        if (name && version && !name.startsWith('@app/')) installed.add(`${name}@${version}`);
    } catch {}
    walk(real);
}

walk(root);

const drift = [...installed].filter((p) => !allowed.has(p)).sort();
console.log(`packages: ${installed.size}, not in the lockfile: ${drift.length}`);
drift.forEach((p) => console.log(`  ${p}`));
process.exit(drift.length ? 1 : 0);
