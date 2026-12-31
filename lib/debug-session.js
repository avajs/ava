import {Buffer} from 'node:buffer';
import {once} from 'node:events';
import http from 'node:http';
import process from 'node:process';

const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
const unavailablePortCodes = new Set(['EADDRINUSE', 'EACCES']);

// The worker opens a native Node inspector and waits for a debugger. The parent exposes a separate loopback gateway
// that proxies the debugger's WebSocket connection to that inspector. Its discovery response identifies the test file
// by URL and, when debugging a selected test, includes that test's title.
//
// Node's inspector API does not notify AVA when a remote debugger attaches or disconnects. Observing the proxied
// connection lets AVA update its interactive UI, keep the worker alive for an attached debugger after tests finish, and
// close the inspector so the worker can exit when the debugger disconnects. The gateway observes the connection without
// parsing CDP messages or stderr.
export default class DebugSession {
	#server;
	// Track both client and upstream sockets so disconnect() can close the gateway.
	#sockets = new Set();
	#closed = false;
	// Only one debugger may attach during a session, even after it disconnects.
	#hasAttached = false;
	#inspectorUrl;
	#releaseCleanup;
	#disconnectAfterRelease = false;
	#hasWorkerExited = false;
	#nativeOutputProbe;
	#finishAfterRelease = false;
	#emitStateChange;
	#sendToWorker;
	#signalError;
	#pid;
	#port;
	#fallbackPort;
	#title;
	#targetUrl;
	#waitForNativeOutput;

	// The signalError callback reports failures that require the worker to stop.
	constructor({emitStateChange, sendToWorker, signalError, pid, port = 0, fallbackPort = 0, title = 'AVA', targetUrl = 'file://', waitForNativeOutput = false}) {
		this.#emitStateChange = emitStateChange;
		this.#sendToWorker = sendToWorker;
		this.#signalError = signalError;
		this.#pid = pid;
		this.#port = port;
		this.#fallbackPort = fallbackPort;
		this.#title = title;
		this.#targetUrl = targetUrl;
		this.#waitForNativeOutput = waitForNativeOutput;
	}

	#releaseWorker(shouldDisconnect = true) {
		if (this.#hasWorkerExited) {
			return;
		}

		// A disconnect can arrive while a continue request is already releasing the worker. Complete the same request, but
		// disconnect afterwards.
		this.#disconnectAfterRelease ||= shouldDisconnect;
		if (this.#releaseCleanup) {
			return;
		}

		// The worker's waitForDebugger() blocks its IPC loop. Release it through CDP first, including when the user
		// disconnects before attaching.
		if (!this.#inspectorUrl) {
			if (this.#disconnectAfterRelease) {
				this.#sendToWorker({type: 'debug-disconnect'});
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
				this.#signalError(error);
			} else if (this.#disconnectAfterRelease) {
				// IPC can be processed again after the worker leaves waitForDebugger().
				this.#sendToWorker({type: 'debug-disconnect'});
				if (this.#waitForNativeOutput) {
					this.#emitStateChange({type: 'debug-released'});
				}
			} else {
				this.#emitStateChange({type: 'debug-continued'});
				if (this.#finishAfterRelease) {
					this.#finishAfterRelease = false;
					this.finishTests();
				}
			}
		};

		// Bound both the CDP request and the subsequent WebSocket close handshake.
		const timer = setTimeout(() => finish(new Error('Timed out releasing the worker inspector')), process.env.TEST_AVA_DEBUG_TIMEOUT ? 10_000 : 1000);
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
			// Closing the inspector before its WebSocket close handshake has completed can crash Node's native inspector IO
			// thread.
			connection.close();
		});
		connection.addEventListener('close', () => {
			finish(hasReleased ? undefined : new Error('Worker inspector closed before startup was released'));
		}, {once: true});
		connection.addEventListener('error', () => finish(new Error('Could not release the worker inspector')), {once: true});
	}

	setPid(pid) {
		this.#pid = pid;
	}

	async prepare() {
		if (this.#server?.listening) {
			return this.#server.address().port;
		}

		// Discovery must point clients at the proxy, not directly at the native inspector; otherwise AVA cannot observe
		// their connections.
		const endpoint = () => `ws://127.0.0.1:${server.address().port}${new URL(this.#inspectorUrl).pathname}`;
		// Restrict Host as well as binding to loopback, to reject DNS rebinding.
		const isAllowedHost = request => {
			const requestedHost = request.headers.host?.toLowerCase();
			return loopbackHosts.some(host => requestedHost === host || requestedHost === `${host}:${server.address().port}`);
		};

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
			// Advertise the selected test's title and test file URL instead of Node's generic target metadata. The connection
			// URLs point at the gateway; Chrome uses the DevTools URLs to open the target.
			if (request.method === 'GET' && (request.url === '/json/list' || request.url === '/json')) {
				result = [{
					id: target.pathname.slice(1),
					type: 'node',
					title: this.#title,
					description: 'AVA test worker',
					url: this.#targetUrl,
					webSocketDebuggerUrl: endpoint(),
					devtoolsFrontendUrl: `devtools://devtools/bundled/js_app.html?experiments=true&v8only=true&ws=${endpoint().slice(5)}`,
					devtoolsFrontendUrlCompat: `devtools://devtools/bundled/inspector.html?experiments=true&v8only=true&ws=${endpoint().slice(5)}`,
				}];
			} else if (request.method === 'GET' && request.url === '/json/version') {
				// Match the inspector's version response format.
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
		// Closing the server does not necessarily close active connections.
		server.on('connection', socket => {
			this.#sockets.add(socket);
			socket.on('close', () => this.#sockets.delete(socket));
			socket.on('error', () => {});
		});
		server.on('upgrade', (request, socket, head) => {
			// The gateway is opened early, before the inspector URL is known.
			if (!this.#inspectorUrl) {
				socket.destroy();
				return;
			}

			const target = new URL(this.#inspectorUrl);
			if (!isAllowedHost(request) || request.url !== target.pathname || this.#closed || this.#hasAttached) {
				socket.destroy();
				return;
			}

			// Forward the WebSocket handshake to the worker and relay bytes without interpreting the debugger's protocol
			// messages.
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
					// When the debugger leaves, close the session and release the worker instead of leaving it waiting for
					// disconnection.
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
				// Preserve bytes already read beyond either HTTP upgrade handshake.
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

					// The UI can now distinguish an attached debugger from one that is still being waited for.
					this.#sendToWorker({type: 'debug-attached'});
					this.#emitStateChange({type: 'debug-attached'});
				};

				if (this.#waitForNativeOutput) {
					// The inspector prints directly to stderr on its IO thread. A second request is handled after that print
					// completes.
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
							this.#signalError(error);
						}
					});
				} else {
					announce();
				}
			});
			upstream.end();
		});

		const listen = async port => {
			server.listen(port, '127.0.0.1');
			await once(server, 'listening');
		};

		try {
			try {
				await listen(this.#port);
			} catch (error) {
				// Only retry a requested fixed port if it is unavailable; a zero fallback lets the OS choose an available port.
				if (!this.#port || !unavailablePortCodes.has(error.code)) {
					throw error;
				}

				try {
					await listen(this.#fallbackPort);
				} catch (fallbackError) {
					if (this.#fallbackPort && unavailablePortCodes.has(fallbackError.code)) {
						throw new Error(`Cannot start debugger: ports ${this.#port} and ${this.#fallbackPort} are unavailable. Stop another debugger and try again.`, {cause: fallbackError});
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
			// A disconnect may have arrived before the worker reported its URL.
			this.#releaseWorker();
			return;
		}

		const port = await this.prepare();
		if (!this.#closed) {
			this.#emitStateChange({
				type: 'debug-listening',
				inspectorUrl: `ws://127.0.0.1:${port}${new URL(inspectorUrl).pathname}`,
				title: this.#title,
				pid: this.#pid,
				pidAttach: Boolean(this.#pid),
			});
		}
	}

	continue() {
		if (!this.#closed && this.#inspectorUrl) {
			this.#releaseWorker(false);
		}
	}

	finishTests() {
		// An attached debugger may still inspect the worker after tests finish. Without one, close the session so the
		// worker can finish.
		if (!this.#hasAttached) {
			if (this.#releaseCleanup && !this.#disconnectAfterRelease) {
				// Let an in-flight continue finish before closing the session.
				this.#finishAfterRelease = true;
			} else {
				this.disconnect('completed');
			}
		}
	}

	disconnect(reason = 'requested') {
		if (reason === 'worker-exit') {
			this.#hasWorkerExited = true;
			// There is no inspector left to release and no worker to notify.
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

		// Release waitForDebugger() even if nobody attached, so the worker can receive the disconnect message and shut down
		// its inspector.
		if (reason !== 'worker-exit') {
			this.#releaseWorker();
		}

		this.#emitStateChange({type: 'debug-disconnected', reason});
	}
}
