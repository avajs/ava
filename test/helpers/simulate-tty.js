import process from 'node:process';
import tty from 'node:tty';

// Call original method to ensure the correct errors are thrown.
const assertHasColorsArguments = count => {
	tty.WriteStream.prototype.hasColors(count);
};

const makeHasColors = colorDepth => (count = 16, env) => {
	// `count` is optional too, so make sure it's not an env object.
	if (env === undefined && typeof count === 'object' && count !== null) {
		count = 16;
	}

	assertHasColorsArguments(count);
	return count <= 2 ** colorDepth;
};

const simulateTTY = (stream, colorDepth) => {
	stream.isTTY = true;
	stream.columns = 80;
	stream.rows = 24;

	if (colorDepth) {
		stream.getColorDepth = () => colorDepth;
	}

	stream.hasColors = makeHasColors(colorDepth);
	stream.clearLine = tty.WriteStream.prototype.clearLine;
	stream.cursorTo = tty.WriteStream.prototype.cursorTo;
	stream.moveCursor = tty.WriteStream.prototype.moveCursor;
};

// The execCli helper spawns tests in a child process. This means that stdout is
// a pipe and not a TTY device. Setting isTTY to true more accurately reflects
// typical testing conditions and tricks AVA into using its fake TTY logic.
if (['all', 'input'].includes(process.env.AVA_SIMULATE_TTY)) {
	process.stdin.isTTY = true;
	process.stdin.setRawMode = value => {
		process.stdin.isRaw = value;
	};
}

if (process.env.AVA_SIMULATE_TTY && process.env.AVA_SIMULATE_TTY !== 'input') {
	const colorDepth = process.env.AVA_TTY_COLOR_DEPTH
		? Number(process.env.AVA_TTY_COLOR_DEPTH)
		: undefined;

	simulateTTY(process.stderr, colorDepth);
	simulateTTY(process.stdout, colorDepth);
}
