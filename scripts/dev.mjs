import { spawn } from 'node:child_process';

const env = process.env;
const server = spawn('node', ['server/index.mjs'], { stdio: 'inherit', env });
const web = spawn(
  'node',
  ['node_modules/vite/bin/vite.js', '--host', '0.0.0.0', '--port', '3000'],
  { stdio: 'inherit', env },
);

let closing = false;
function stop(code = 0) {
  if (closing) return;
  closing = true;
  server.kill('SIGTERM');
  web.kill('SIGTERM');
  setTimeout(() => {
    server.kill('SIGKILL');
    web.kill('SIGKILL');
    process.exit(code);
  }, 1200).unref();
}

server.on('exit', (code) => {
  if (!closing) {
    console.error(`[dev] API server stopped (${code ?? 0}).`);
    stop(code ?? 1);
  }
});
web.on('exit', (code) => {
  if (!closing) {
    console.error(`[dev] Vite stopped (${code ?? 0}).`);
    stop(code ?? 1);
  }
});

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
