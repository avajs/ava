import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const outputFlags = constants.O_WRONLY | constants.O_CREAT; // eslint-disable-line no-bitwise

async function writeChunk(file, chunk) {
	for (let offset = 0; offset < chunk.length;) {
		const {bytesWritten} = await file.write(chunk, offset); // eslint-disable-line no-await-in-loop
		if (bytesWritten === 0) {
			throw new Error('Unable to write worker output');
		}

		offset += bytesWritten;
	}
}

export default async function openWorkerOutputFiles({stdout, stderr, cwd}) { // eslint-disable-line complexity
	if (stdout === '' || stderr === '') {
		throw new Error('Worker output file path must not be empty');
	}

	const stdoutPath = stdout === undefined ? undefined : path.resolve(cwd, stdout);
	const stderrPath = stderr === undefined ? undefined : path.resolve(cwd, stderr);
	let stdoutFile;
	let stderrFile;
	const paths = new Set();
	try {
		if (stdoutPath) {
			stdoutFile = await fs.open(stdoutPath, outputFlags);
			paths.add(stdoutPath);
			paths.add(await fs.realpath(stdoutPath));
		}

		if (stderrPath) {
			stderrFile = await fs.open(stderrPath, outputFlags);
			paths.add(stderrPath);
			paths.add(await fs.realpath(stderrPath));
		}

		if (stdoutFile && stderrFile) {
			const [stdoutStat, stderrStat] = await Promise.all([stdoutFile.stat(), stderrFile.stat()]);
			if (stdoutStat.dev === stderrStat.dev && stdoutStat.ino === stderrStat.ino) {
				await stderrFile.close();
				stderrFile = stdoutFile;
			}
		}

		await Promise.all([stdoutFile?.truncate(), stderrFile !== stdoutFile && stderrFile?.truncate()]);
	} catch (error) {
		await Promise.all([stdoutFile?.close(), stderrFile !== stdoutFile && stderrFile?.close()]);
		throw error;
	}

	const stdoutTarget = stdoutFile && {file: stdoutFile, pending: Promise.resolve()};
	const stderrTarget = stderrFile === stdoutFile ? stdoutTarget : stderrFile && {file: stderrFile, pending: Promise.resolve()};
	return {
		paths: [...paths],
		write(type, chunk) {
			const target = type === 'worker-stdout' ? stdoutTarget : stderrTarget;
			if (!target) {
				return undefined;
			}

			target.pending = target.pending.then(() => writeChunk(target.file, chunk));
			return target.pending;
		},
		async flush() {
			await Promise.all([stdoutTarget?.pending, stderrTarget?.pending]);
		},
		async close() {
			try {
				await this.flush();
			} finally {
				await Promise.all([stdoutFile?.close(), stderrFile !== stdoutFile && stderrFile?.close()]);
			}
		},
	};
}
