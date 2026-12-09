const { spawn } = require('node:child_process');
(async () => {
  const { createServer } = await import('vite');
  const server = await createServer();
  await server.listen();
  const child = spawn(require('electron'), ['.'], { stdio: 'inherit', env: { ...process.env, STICKY_DEV_URL: server.resolvedUrls.local[0] } });
  child.on('exit', async code => { await server.close(); process.exit(code || 0); });
})();
