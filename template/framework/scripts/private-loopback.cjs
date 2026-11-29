function loopbackPort(value) {
  if (!/^\d+$/.test(value || '') || Number(value) < 1024 || Number(value) > 65535) {
    throw Error('Expected an explicit project loopback port (1024–65535).');
  }
  return Number(value);
}

function listenLoopback(server, value) {
  const port = loopbackPort(value);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({host: '127.0.0.1', port, exclusive: true}, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

module.exports = {loopbackPort, listenLoopback};
