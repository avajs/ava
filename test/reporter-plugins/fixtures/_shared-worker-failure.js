export default async function factory({negotiateProtocol}) {
	const protocol = negotiateProtocol(['ava-4']);
	protocol.ready();
	for await (const message of protocol.subscribe()) { // eslint-disable-line no-unreachable-loop
		throw new Error(`Shared worker diagnostic: ${message.data}`);
	}
}
