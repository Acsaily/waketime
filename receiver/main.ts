import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openReceiver } from './server';

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`Missing ${name}`);
  return value;
}

function start() {
  const origin = required('WAKETIME_ORIGIN');
  const originUrl = new URL(origin);
  if (originUrl.port === '0') throw new Error('Configure a stable HTTPS origin');
  const host = process.env.WAKETIME_HOST || '127.0.0.1';
  const port = Number(process.env.WAKETIME_PORT || originUrl.port || 443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid WAKETIME_PORT');
  const password = required('WAKETIME_ADMIN_PASSWORD');
  const cert = readFileSync(required('WAKETIME_TLS_CERT'));
  const key = readFileSync(required('WAKETIME_TLS_KEY'));
  const certificatePem = process.env.WAKETIME_PAIR_CA
    ? readFileSync(process.env.WAKETIME_PAIR_CA, 'utf8')
    : undefined;
  const databasePath = resolve(process.env.WAKETIME_DB || 'data/receiver.sqlite');
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const receiver = openReceiver({ databasePath, password, origin, cert, key, certificatePem });
  receiver.server.once('error', () => {
    receiver.close();
    console.error('Unable to listen on configured HTTPS address');
    process.exitCode = 1;
  });
  receiver.server.listen(port, host, () =>
    console.log(`Waketime receiver listening on ${originUrl.origin}`),
  );
  let closing = false;
  function stop() {
    if (closing) return;
    closing = true;
    receiver.server.close(() => receiver.close());
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

try {
  process.umask(0o077);
  start();
} catch {
  // Startup configuration and filesystem errors may include private paths or
  // credentials. The configuration reference lists all required inputs.
  console.error(
    'Receiver startup failed; check the required environment variables, HTTPS key/certificate and database access in receiver/README.md.',
  );
  process.exitCode = 1;
}
