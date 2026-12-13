#!/usr/bin/env node
'use strict';
// Copies the host-independent core (../core) into media/core so the extension is self-contained.
// media/core is generated (git-ignored); run this before launching the extension or packaging it.
const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, '..', '..', 'core');
const dest = path.resolve(__dirname, '..', 'media', 'core');

if (!fs.existsSync(path.join(src, 'md-core.js'))) {
  console.error(`sync-core: ${src} not found — run this from inside the MDViewer repository.`);
  process.exit(1);
}
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(src, dest, { recursive: true });
const files = fs.readdirSync(dest, { recursive: true }).filter((f) => fs.statSync(path.join(dest, f)).isFile());
console.log(`sync-core: copied ${files.length} files to ${path.relative(process.cwd(), dest) || dest}`);
