import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const apiPort = process.env.EASYSIM_API_PORT || '8786';
const webPort = process.env.EASYSIM_WEB_PORT || '5186';

const env = {
  ...process.env,
  EASYSIM_API_PORT: apiPort,
  EASYSIM_WEB_PORT: webPort,
};

console.log(`[EasySim] Starting backend API server on http://127.0.0.1:${apiPort} ...`);
const apiProc = spawn(process.execPath, ['server/index.mjs'], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
console.log(`[EasySim] Starting Vite workbench UI on http://127.0.0.1:${webPort} ...`);
const webProc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', webPort], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

function shutdown() {
  if (!apiProc.killed) apiProc.kill();
  if (!webProc.killed) webProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
apiProc.on('exit', (code) => {
  if (code && code !== 0) {
    console.error(`[EasySim] Backend server exited with code ${code}`);
  }
});
