import { execFile } from 'node:child_process';
import { loadConfig } from './src/config.js';
import { createApp } from './src/app.js';

const config = loadConfig();
const app = createApp(config);
await app.listen();
const url = `http://${config.address}:${config.port}/${app.token ? `?token=${app.token}` : ''}`;
console.log(`Parallel AI Console • ${url}`);
if (app.token) console.log('Keep this link private: it grants control of your terminals. Set PARALLEL_AI_AUTH=off to disable the token.');

if (process.argv.includes('--open') || /^(1|true|yes)$/i.test(process.env.PARALLEL_AI_OPEN || '')) {
  const [opener, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(opener, args, { windowsHide: true }, () => {});
}

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await Promise.race([app.close(), new Promise(r => setTimeout(r, 2500))]);
  process.exit(0);
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
