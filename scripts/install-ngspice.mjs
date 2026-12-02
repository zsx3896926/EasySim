#!/usr/bin/env node
/**
 * Installs official Windows 64-bit ngspice console binary into tools/ngspice/
 * so EasySim can cross-check MNA results and run native .SUBCKT/.MODEL decks.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const TARGET_DIR = path.join(REPO_ROOT, 'tools', 'ngspice');
const EXPECTED_BIN = path.join(TARGET_DIR, 'Spice64', 'bin', 'ngspice_con.exe');
const ALT_BIN = path.join(TARGET_DIR, 'bin', 'ngspice_con.exe');

const MIRRORS = [
  'https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/old-releases/44.2/ngspice-44.2_64.7z',
  'https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/old-releases/44/ngspice-44_64.7z',
  'https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/old-releases/43/ngspice-43_64.7z',
];

function findExisting() {
  if (fs.existsSync(EXPECTED_BIN)) return EXPECTED_BIN;
  if (fs.existsSync(ALT_BIN)) return ALT_BIN;
  return null;
}

const existing = findExisting();
if (existing) {
  try {
    const out = execFileSync(existing, ['--version'], { encoding: 'utf8', timeout: 8000 });
    console.log(`[setup:ngspice] Already installed: ${existing}`);
    console.log(out.trim().split('\n')[0]);
    process.exit(0);
  } catch {
    // Reinstall if existing binary fails to launch.
  }
}

fs.mkdirSync(TARGET_DIR, { recursive: true });
const tmpArchive = path.join(os.tmpdir(), `ngspice_${Date.now()}.7z`);

let downloaded = false;
for (const url of MIRRORS) {
  console.log(`[setup:ngspice] Trying ${url} ...`);
  try {
    execFileSync(
      'curl.exe',
      ['-fsSL', '-L', '--retry', '2', '-o', tmpArchive, url],
      { stdio: 'inherit', timeout: 120000 }
    );
    const st = fs.statSync(tmpArchive);
    const head = fs.readFileSync(tmpArchive).subarray(0, 6);
    const is7z = head[0] === 0x37 && head[1] === 0x7a && head[2] === 0xbc && head[3] === 0xaf;
    if (st.size > 1_000_000 && is7z) {
      downloaded = true;
      break;
    }
    console.warn(`[setup:ngspice] Downloaded file is not a valid 7z archive (size=${st.size}), trying next mirror.`);
  } catch (err) {
    console.warn(`[setup:ngspice] Mirror failed: ${err.message}`);
  }
}

if (!downloaded) {
  try { fs.rmSync(tmpArchive, { force: true }); } catch {}
  console.error('[setup:ngspice] Failed to download a valid ngspice-44/43 Windows 7z archive.');
  process.exit(1);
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
