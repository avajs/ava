import {Buffer} from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default class OutputSpool {
	constructor(reportStream, stdStream) {
		this.streams = [reportStream, stdStream];
		this.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-output-'));
		this.file = path.join(this.directory, 'output');
		try {
			this.fd = fs.openSync(this.file, 'w+', 0o600);
		} catch (error) {
			fs.rmdirSync(this.directory);
			throw error;
		}
	}

	write(index, chunk) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		const header = Buffer.allocUnsafe(5);
		header[0] = index;
		header.writeUInt32BE(bytes.length, 1);
		for (const buffer of [header, bytes]) {
			let offset = 0;
			while (offset < buffer.length) {
				const written = fs.writeSync(this.fd, buffer, offset);
				if (written === 0) {
					throw new Error('Unable to write buffered reporter output');
				}

				offset += written;
			}
		}
	}

	replay(streams = this.streams) {
		let position = 0;
		const read = (size, isEndAllowed = false) => {
			const buffer = Buffer.allocUnsafe(size);
			let offset = 0;
			while (offset < size) {
				const count = fs.readSync(this.fd, buffer, offset, size - offset, position);
				if (count === 0) {
					if (isEndAllowed && offset === 0) {
						return null;
					}

					throw new Error('Unexpected end of buffered reporter output');
				}

				offset += count;
				position += count;
			}

			return buffer;
		};

		let header;
		while ((header = read(5, true)) !== null) {
			const bytes = read(header.readUInt32BE(1));
			streams[header[0]].write(bytes);
		}
	}

	close() {
		try {
			fs.closeSync(this.fd);
		} finally {
			fs.unlinkSync(this.file);
			fs.rmdirSync(this.directory);
		}
	}
}
