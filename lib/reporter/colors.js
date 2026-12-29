import {chalk} from '../chalk.js';

const colors = {
	get log() {
		return chalk.gray;
	},
	get title() {
		return chalk.bold;
	},
	get file() {
		return chalk.cyan;
	},
	get error() {
		return chalk.red;
	},
	get skip() {
		return chalk.yellow;
	},
	get todo() {
		return chalk.blue;
	},
	get pass() {
		return chalk.green;
	},
	get duration() {
		return chalk.gray.dim;
	},
	get errorSource() {
		return chalk.gray;
	},
	get errorStack() {
		return chalk.gray;
	},
	get errorStackInternal() {
		return chalk.gray.dim;
	},
	get stack() {
		return chalk.red;
	},
	get information() {
		return chalk.magenta;
	},
	get key() {
		return chalk.cyan.bold;
	},
};

export default colors;
