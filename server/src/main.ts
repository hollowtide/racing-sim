import { fileURLToPath } from 'node:url';
import { startServer } from './server';

const port = Number(process.env.PORT ?? 8787);
// Same relative path from src/ (dev) and dist/ (production).
const clientDir = fileURLToPath(new URL('../../client/dist', import.meta.url));

const server = await startServer({ port, clientDir });
console.log(`Racing Sim server on http://localhost:${server.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void server.close().then(() => process.exit(0)));
}
