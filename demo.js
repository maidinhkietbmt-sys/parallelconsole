import { createInterface } from 'node:readline';

const name = process.argv[2];
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
console.log('\x1b[38;5;114m●  Phiên demo đang chạy\x1b[0m');
console.log(`\x1b[1m${name}\x1b[0m`);
console.log('');
console.log('Nhập một dòng để thử gửi dữ liệu vào terminal này.');
console.log('Gõ work để giả lập một agent đang làm việc (có bước chờ duyệt).');
console.log('Gõ exit để kết thúc phiên.');
console.log('');
input.setPrompt('\x1b[38;5;114m›\x1b[0m ');
input.prompt();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let approve = null;

/** "work": act like a coding agent (the markers Codex prints), so the Workflow view has something to show. */
async function work() {
  const done = [];
  const step = async (text, ms = 1200) => {
    process.stdout.write(`\r\x1b[2K\x1b[90m• Working (${done.length}s • esc to interrupt)\x1b[0m`);
    await sleep(ms);
    process.stdout.write('\r\x1b[2K');
    console.log(text);
    done.push(text);
  };
  await step('• Explored');
  console.log('  └ Read demo.js');
  await step('• Ran npm test');
  await step('• Edited src/app.js (+3 -1)');
  console.log('');
  console.log('Would you like to run the following command?');
  console.log('');
  console.log('  $ git status --short');
  console.log('');
  console.log('› 1. Yes, proceed (y)');
  console.log('  2. No (n)');
  const answer = await new Promise(resolve => { approve = resolve; });
  approve = null;
  // Like a real agent, the prompt disappears once answered.
  process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
  for (const line of done) console.log(line);
  if (answer === 'y') await step('• Ran git status --short');
  else console.log('Bỏ qua lệnh.');
  await step('• Added docs/demo.md (+12 -0)');
  console.log('Xong. Gõ work để chạy lại.');
  input.prompt();
}

input.on('line', line => {
  if (approve) { approve(line.trim().toLowerCase().startsWith('y') ? 'y' : 'n'); return; }
  if (line.trim() === 'work') { work(); return; }
  if (line.trim() === 'exit') return input.close();
  const safeText = [...line].filter(char => char >= ' ' && char !== '\x7f').join('');
  console.log(`\x1b[90mĐã nhận\x1b[0m  ${safeText}`);
  input.prompt();
});
input.on('close', () => process.exit(0));
