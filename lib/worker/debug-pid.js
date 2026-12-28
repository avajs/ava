import process from 'node:process';

// VS Code discovers the gateway port from this process's Node arguments.
process.on('disconnect', () => process.exit());
