import process from 'node:process';

process.stdin.isTTY = true;
process.stdin.setRawMode = () => {};
process.stdout.isTTY = true;
process.stdout.columns = 80;
process.stdout.rows = 24;
process.stdout.clearLine = () => true;
process.stdout.cursorTo = () => true;
