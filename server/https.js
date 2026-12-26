'use strict';
// HTTPS ohne Einrichtung: Derselbe Port nimmt HTTP (z. B. vom Cloudflare-Tunnel) und HTTPS an.
// Das Zertifikat ist selbst ausgestellt und bleibt im Datenordner, damit der Browser seine Ausnahme wiedererkennt.
const fs = require('fs');
const net = require('net');
const path = require('path');
const https = require('https');
const { X509Certificate, createPrivateKey } = require('crypto');
const { execFileSync } = require('child_process');

const DAY = 86400000;

function loadCert(dir) {
  const keyFile = path.join(dir, 'key.pem'), certFile = path.join(dir, 'cert.pem');
  const read = () => {
    const key = fs.readFileSync(keyFile), cert = fs.readFileSync(certFile), x = new X509Certificate(cert);
    if (!x.checkPrivateKey(createPrivateKey(key))) throw new Error('key does not match');
    return { key, cert, left: Date.parse(x.validTo) - Date.now() };
  };
  try { const c = read(); if (c.left > 30 * DAY) return c; } catch { /* fehlt oder beschädigt: neu ausstellen */ }
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-sha256',
    '-days', '3650', '-subj', '/CN=Remote Booth', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', keyFile, '-out', certFile], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30000 });
  try { fs.chmodSync(keyFile, 0o600); } catch { /* Dateisystem ohne Rechte */ }
  return read();
}

// Lauscht auf dem Port und reicht jede Verbindung anhand des ersten Bytes an HTTP oder HTTPS weiter.
// Ohne Zertifikat läuft der HTTP-Server allein wie bisher.
function listen(httpServer, port, dir, cb) {
  let cert;
  try { cert = loadCert(dir); } catch (e) {
    console.warn(`WARNING – built-in HTTPS is off: ${String(e.stderr || e.message).trim()}`);
    return httpServer.listen(port, () => cb(false));
  }
  const tls = https.createServer({ key: cert.key, cert: cert.cert });
  for (const ev of ['request', 'upgrade']) for (const fn of httpServer.listeners(ev)) tls.on(ev, fn);

  const front = net.createServer({ noDelay: true }, sock => {
    const drop = () => sock.destroy();
    sock.on('error', drop);
    sock.setTimeout(60000, drop); // Verbindung, über die nie etwas kommt
    sock.once('data', first => {
      sock.pause();
      sock.setTimeout(0);
      sock.removeListener('timeout', drop);
      sock.removeListener('error', drop);
      sock.unshift(first);
      if (first[0] === 0x16) tls.emit('connection', sock); // TLS-Handshake
      else { httpServer.emit('connection', sock); sock.resume(); }
    });
  });
  return front.listen(port, () => {
    // Beide Server lauschen nicht selbst; das Ereignis startet ihre Zeitüberwachung für hängende Anfragen
    httpServer.emit('listening');
    tls.emit('listening');
    cb(true);
  });
}

module.exports = { listen };
