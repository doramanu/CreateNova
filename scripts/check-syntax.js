// The browser code has no build step, so nothing else would catch a typo or a broken import
// before a user does. This parses every client module and checks that each import resolves.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const served = { '/shared/': path.join(root, 'shared'), '/': path.join(root, 'web') };

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : p.endsWith('.js') ? [p] : [];
  });
}

let problems = 0;
for (const file of [...files(path.join(root, 'web')), ...files(path.join(root, 'shared'))]) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    problems++;
    console.error(`✖ ${path.relative(root, file)}\n${err.stderr}`);
  }
  const source = fs.readFileSync(file, 'utf8');
  for (const [, spec] of source.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
    let target;
    if (spec.startsWith('.')) target = path.resolve(path.dirname(file), spec);
    else if (spec.startsWith('/shared/')) target = path.join(served['/shared/'], spec.slice('/shared/'.length));
    else if (spec.startsWith('/')) target = path.join(served['/'], spec.slice(1));
    else { problems++; console.error(`✖ ${path.relative(root, file)}: bare import "${spec}" will not load in the browser`); continue; }
    if (!fs.existsSync(target)) { problems++; console.error(`✖ ${path.relative(root, file)}: "${spec}" does not exist`); }
  }
}
if (problems) process.exit(1);
console.log('✔ client modules parse and every import resolves');
