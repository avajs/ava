import process from 'node:process';

// PID-based debugger discovery reads the gateway port from this process's Node arguments.
process.on('disconnect', () => process.exit());
