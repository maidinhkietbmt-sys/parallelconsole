import { loadConfig } from './src/config.js';
import { createApp } from './src/app.js';

const config = loadConfig();
const app = createApp(config);
await app.listen();
console.log(`Parallel AI Console • http://${config.address}:${config.port}`);

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await Promise.race([app.close(), new Promise(r => setTimeout(r, 2500))]);
  process.exit(0);
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
