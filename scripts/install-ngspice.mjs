#!/usr/bin/env node
/**
 * Installs official Windows 64-bit ngspice console binary into tools/ngspice/
 * so EasySim can cross-check MNA results and run native .SUBCKT/.MODEL decks.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const TARGET_DIR = path.join(REPO_ROOT, 'tools', 'ngspice');
const EXPECTED_BIN = path.join(TARGET_DIR, 'Spice64', 'bin', 'ngspice_con.exe');
const ALT_BIN = path.join(TARGET_DIR, 'bin', 'ngspice_con.exe');

const ARCHIVE = 'https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/old-releases/44.2/ngspice-44.2_64.7z';
const ARCHIVE_SHA256 = '89fa7ae9ffcf5412aeab4c4388c881287370d442651d62863fcca7201ebda491';

function findExisting() {
  if (fs.existsSync(EXPECTED_BIN)) return EXPECTED_BIN;
  if (fs.existsSync(ALT_BIN)) return ALT_BIN;
  return null;
}

const existing = findExisting();
if (existing) {
  try {
    const out = execFileSync(existing, ['--version'], { encoding: 'utf8', timeout: 8000 });
    if (!/ngspice-44\.2\b/i.test(out)) throw new Error('Existing version does not match 44.2');
    console.log(`[setup:ngspice] Already installed: ${existing}`);
    console.log(out.trim().split('\n')[0]);
    process.exit(0);
  } catch {
    // Reinstall if existing binary fails to launch.
  }
}

fs.mkdirSync(TARGET_DIR, { recursive: true });
const tmpArchive = path.join(os.tmpdir(), `ngspice_${Date.now()}.7z`);

try {
  console.log(`[setup:ngspice] Downloading ${ARCHIVE} ...`);
  execFileSync('curl.exe', ['-fsSL', '--retry', '3', '-o', tmpArchive, ARCHIVE], {
    stdio: 'inherit', timeout: 120000,
  });
  if (createHash('sha256').update(fs.readFileSync(tmpArchive)).digest('hex') !== ARCHIVE_SHA256) {
    throw new Error('SHA-256 mismatch for the pinned ngspice 44.2 archive');
  }
} catch (err) {
  fs.rmSync(tmpArchive, { force: true });
  throw err;
}

console.log(`[setup:ngspice] Extracting into ${TARGET_DIR} ...`);
try {
  execFileSync('tar.exe', ['-xf', tmpArchive, '-C', TARGET_DIR], { stdio: 'inherit', timeout: 120000 });
} catch (err) {
  // Windows bsdtar prints "Archive entry has empty or unreadable filename" for empty 7z entries
  // and exits with 1 even after extracting all binaries cleanly.
  if (!findExisting()) {
    throw err;
  }
} finally {
  try { fs.rmSync(tmpArchive, { force: true }); } catch {}
}

const bin = findExisting();
if (!bin) {
  console.error('[setup:ngspice] Extraction completed but ngspice_con.exe was not found.');
  process.exit(1);
}

const verOut = execFileSync(bin, ['--version'], {
  encoding: 'utf8',
  cwd: path.dirname(bin),
  timeout: 8000,
});
console.log(`[setup:ngspice] Installed: ${bin}`);
console.log(verOut.trim().split('\n')[0]);
