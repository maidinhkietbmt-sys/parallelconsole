import { createInterface } from 'node:readline';

const name = process.argv[2];
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
console.log('\x1b[38;5;114m●  Phiên demo đang chạy\x1b[0m');
console.log(`\x1b[1m${name}\x1b[0m`);
console.log('');
console.log('Nhập một dòng để thử gửi dữ liệu vào terminal này.');
console.log('Gõ exit để kết thúc phiên.');
console.log('');
input.setPrompt('\x1b[38;5;114m›\x1b[0m ');
input.prompt();
input.on('line', line => {
  if (line.trim() === 'exit') return input.close();
  const safeText = [...line].filter(char => char >= ' ' && char !== '\x7f').join('');
  console.log(`\x1b[90mĐã nhận\x1b[0m  ${safeText}`);
  input.prompt();
});
input.on('close', () => process.exit(0));
