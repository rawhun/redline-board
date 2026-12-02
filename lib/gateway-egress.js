import dns from 'node:dns';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

const nonPublic = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3], ['168.63.129.16', 32],
]) {
  nonPublic.addSubnet(address, bits, 'ipv4');
}
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  nonPublic.addSubnet(address, bits, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress({ address, family }) {
  if (family === 4) return isIP(address) === 4 && !nonPublic.check(address, 'ipv4');
  return family === 6 && isIP(address) === 6 && globalV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true }, (error, records) => {
    if (error || !records?.length) {
      return callback(Object.assign(new Error('Gateway DNS lookup failed.'), { code: 'GATEWAY_DNS' }));
    }
    if (!records.every(isPublicAddress)) {
      return callback(Object.assign(new Error('Gateway DNS contains a non-public address.'), { code: 'GATEWAY_PRIVATE' }));
    }
    if (options.all) return callback(null, records);
    const record = records.find(({ family }) => !options.family || options.family === family);
    if (!record) return callback(Object.assign(new Error('Gateway DNS has no address for this request.'), { code: 'GATEWAY_DNS' }));
    return callback(null, record.address, record.family);
  });
}

export function requestPublicGateway(url, { method, headers, body, signal }) {
  const endpoint = new URL(url);
  return new Promise((resolve, reject) => {
    const request = https.request(endpoint, {
      method, headers: { ...headers, 'accept-encoding': 'identity' }, signal,
      // Resolve through the socket lookup so TLS connects to exactly these checked addresses.
      lookup: publicLookup, agent: false, servername: endpoint.hostname, rejectUnauthorized: true,
    }, (response) => {
      const status = response.statusCode;
      resolve({ status, ok: status >= 200 && status < 300, body: Readable.toWeb(response) });
    });
    request.once('error', reject);
    request.end(body);
  });
}
