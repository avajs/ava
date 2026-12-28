import {Buffer} from 'node:buffer';
import http from 'node:http';
import process from 'node:process';

// Node's inspector API does not expose remote connection lifecycle events. A
// loopback gateway tracks real WebSocket connections without parsing CDP or stderr.
export default class DebugSession {
	#server;
	#sockets = new Set();
	#closed = false;
	#hasAttached = false;
	#inspectorUrl;
	#releaseCleanup;
	#disconnectAfterRelease = false;
	#hasWorkerExited = false;
	#nativeOutputProbe;
	#finishAfterRelease = false;

	constructor({emit, send, signalError, pid, port = 0, fallbackPort = 0, title = 'AVA', targetUrl = 'file://', waitForNativeOutput = false}) {
		this.emit = emit;
		this.send = send;
		this.signalError = signalError;
		this.pid = pid;
		this.port = port;
		this.fallbackPort = fallbackPort;
		this.title = title;
		this.targetUrl = targetUrl;
		this.waitForNativeOutput = waitForNativeOutput;
	}

	#releaseWorker(shouldDisconnect = true) {
		if (this.#hasWorkerExited) {
			return;
		}

		this.#disconnectAfterRelease ||= shouldDisconnect;
		if (this.#releaseCleanup) {
			return;
		}

		// The worker's waitForDebugger() blocks its IPC loop. Release it through
		// CDP first, including when the user disconnects before attaching.
		if (!this.#inspectorUrl) {
			if (this.#disconnectAfterRelease) {
				this.send({type: 'debug-disconnect'});
			}

			return;
		}

		const connection = new WebSocket(this.#inspectorUrl);
		let hasFinished = false;
		let hasReleased = false;
		const cleanup = () => {
			hasFinished = true;
			clearTimeout(timer);
			connection.close();
			this.#releaseCleanup = undefined;
		};

		const finish = error => {
			if (hasFinished) {
				return;
			}

			cleanup();
			if (error) {
				this.signalError(error);
			} else if (this.#disconnectAfterRelease) {
				this.send({type: 'debug-disconnect'});
				if (this.waitForNativeOutput) {
					this.emit({type: 'debug-released'});
				}
			} else {
				this.emit({type: 'debug-continued'});
				if (this.#finishAfterRelease) {
					this.#finishAfterRelease = false;
					this.finishTests();
				}
			}
		};

		const timer = setTimeout(() => finish(new Error('Timed out releasing the worker inspector')), 1000);
		this.#releaseCleanup = cleanup;
		connection.addEventListener('open', () => {
			connection.send(JSON.stringify({id: 1, method: 'Runtime.runIfWaitingForDebugger'}));
		}, {once: true});
		connection.addEventListener('message', event => {
			const message = JSON.parse(event.data);
			if (message.id !== 1) {
				return;
			}

			if (message.error) {
				finish(new Error(message.error.message));
				return;
			}

			hasReleased = true;
			// Closing the inspector before its WebSocket close handshake has
			// completed can crash Node's native inspector IO thread.
			connection.close();
		});
		connection.addEventListener('close', () => {
			finish(hasReleased ? undefined : new Error('Worker inspector closed before startup was released'));
		}, {once: true});
		connection.addEventListener('error', () => finish(new Error('Could not release the worker inspector')), {once: true});
	}

	async prepare() {
		if (this.#server?.listening) {
			return this.#server.address().port;
		}

		const endpoint = () => `ws://127.0.0.1:${server.address().port}${new URL(this.#inspectorUrl).pathname}`;
		const isAllowedHost = request => ['127.0.0.1', 'localhost', '[::1]']
			.some(host => [host, `${host}:${server.address().port}`].includes(request.headers.host?.toLowerCase()));
		const server = http.createServer((request, response) => {
			if (!isAllowedHost(request)) {
				response.writeHead(403);
				response.end();
				return;
			}

			if (!this.#inspectorUrl) {
				response.writeHead(503);
				response.end();
				return;
			}

			const target = new URL(this.#inspectorUrl);
			let result;
			if (request.method === 'GET' && (request.url === '/json/list' || request.url === '/json')) {
				result = [{
					id: target.pathname.slice(1),
					type: 'node',
					title: this.title,
					description: 'AVA test worker',
					url: this.targetUrl,
					faviconUrl: 'https://nodejs.org/static/images/favicons/favicon.ico',
					webSocketDebuggerUrl: endpoint(),
					devtoolsFrontendUrl: `devtools://devtools/bundled/js_app.html?experiments=true&v8only=true&ws=${endpoint().slice(5)}`,
					devtoolsFrontendUrlCompat: `devtools://devtools/bundled/inspector.html?experiments=true&v8only=true&ws=${endpoint().slice(5)}`,
				}];
			} else if (request.method === 'GET' && request.url === '/json/version') {
				result = {
					Browser: `node.js/${process.version}`,
					'Protocol-Version': '1.1',
				};
			}

			if (result) {
				const body = JSON.stringify(result);
				response.writeHead(200, {
					'content-type': 'application/json; charset=UTF-8',
					'content-length': Buffer.byteLength(body),
					'cache-control': 'no-store',
				});
				response.end(body);
				return;
			}

			response.writeHead(404);
			response.end();
		});
		this.#server = server;
		server.on('connection', socket => {
			this.#sockets.add(socket);
			socket.on('close', () => this.#sockets.delete(socket));
			socket.on('error', () => {});
		});
		server.on('upgrade', (request, socket, head) => {
			if (!this.#inspectorUrl) {
				socket.destroy();
				return;
			}

			const target = new URL(this.#inspectorUrl);
			if (!isAllowedHost(request) || request.url !== target.pathname || this.#closed || this.#hasAttached) {
				socket.destroy();
				return;
			}

			const upstream = http.request({
				hostname: target.hostname,
				port: target.port,
				path: target.pathname,
				headers: {...request.headers, host: target.host},
			});
			upstream.on('error', () => socket.destroy());
			socket.on('close', () => upstream.destroy());
			upstream.on('response', response => {
				response.resume();
				socket.destroy();
			});
			upstream.on('upgrade', (response, remote, remoteHead) => {
				this.#sockets.add(remote);
				remote.on('error', () => socket.destroy());
				remote.on('close', () => {
					this.#sockets.delete(remote);
					this.disconnect('remote');
				});
				socket.on('close', () => remote.destroy());
				if (this.#closed || socket.destroyed) {
					remote.destroy();
					socket.destroy();
					return;
				}

				this.#hasAttached = true;
				socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(response.headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')}\r\n`);
				if (remoteHead.length > 0) {
					socket.write(remoteHead);
				}

				if (head.length > 0) {
					remote.write(head);
				}

				socket.pipe(remote);
				remote.pipe(socket);
				const announce = () => {
					if (this.#closed || socket.destroyed || remote.destroyed) {
						return;
					}

					this.send({type: 'debug-attached'});
					this.emit({type: 'debug-attached'});
				};

				if (this.waitForNativeOutput) {
					// The inspector prints directly to stderr on its IO thread.
					// A second request is handled after that print completes.
					const probe = http.get({hostname: target.hostname, port: target.port, path: '/json/version'}, probeResponse => {
						probeResponse.resume();
						announce();
					});
					this.#nativeOutputProbe = probe;
					probe.on('close', () => {
						if (this.#nativeOutputProbe === probe) {
							this.#nativeOutputProbe = undefined;
						}
					});
					probe.setTimeout(1000, () => probe.destroy(new Error('Timed out waiting for the worker inspector')));
					probe.on('error', error => {
						if (!this.#closed) {
							this.signalError(error);
						}
					});
				} else {
					announce();
				}
			});
			upstream.end();
		});

		const listen = port => new Promise((resolve, reject) => {
			const onError = error => reject(error);
			server.once('error', onError);
			server.listen(port, '127.0.0.1', () => {
				server.off('error', onError);
				resolve();
			});
		});
		try {
			try {
				await listen(this.port);
			} catch (error) {
				if (!this.port || !['EADDRINUSE', 'EACCES'].includes(error.code)) {
					throw error;
				}

				try {
					await listen(this.fallbackPort);
				} catch (fallbackError) {
					if (this.fallbackPort && ['EADDRINUSE', 'EACCES'].includes(fallbackError.code)) {
						throw new Error(`Cannot start debugger: ports ${this.port} and ${this.fallbackPort} are unavailable. Stop another debugger and try again.`, {cause: fallbackError});
					}

					throw fallbackError;
				}
			}
		} catch (error) {
			this.disconnect('error');
			throw error;
		}

		return server.address().port;
	}

	async listen(inspectorUrl) {
		this.#inspectorUrl = inspectorUrl;
		if (this.#closed) {
			this.#releaseWorker();
			return;
		}

		const port = await this.prepare();
		if (!this.#closed) {
			this.emit({
				type: 'debug-listening',
				inspectorUrl: `ws://127.0.0.1:${port}${new URL(inspectorUrl).pathname}`,
				title: this.title,
				pid: this.pid,
				pidAttach: Boolean(this.pid),
			});
		}
	}

	continue() {
		if (!this.#closed && this.#inspectorUrl) {
			this.#releaseWorker(false);
		}
	}

	finishTests() {
		if (!this.#hasAttached) {
			if (this.#releaseCleanup && !this.#disconnectAfterRelease) {
				this.#finishAfterRelease = true;
			} else {
				this.disconnect('completed');
			}
		}
	}

	disconnect(reason = 'requested') {
		if (reason === 'worker-exit') {
			this.#hasWorkerExited = true;
			this.#releaseCleanup?.();
		}

		if (this.#closed) {
			return;
		}

		this.#closed = true;
		this.#nativeOutputProbe?.destroy();
		this.#server?.close();
		for (const socket of this.#sockets) {
			socket.destroy();
		}

		if (reason !== 'worker-exit') {
			this.#releaseWorker();
		}

		this.emit({type: 'debug-disconnected', reason});
	}
}
