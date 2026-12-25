// The device lane's push body (docker/android-emulator.sh): what apushd
// would hand a UnifiedPush distributor for this app, made here with no
// server. Prints it in base64 for the fake distributor's PUSH broadcast.
//
//   node push.mjs <p256dh> <auth> <envelope_key> <tag> <summary-json>
//
// Two layers, as in production: mod_apush's envelope (mod_apush.erl seal/2,
// opened by src-tauri/src/push_crypto.rs open_envelope: version 1 ||
// ephemeral X25519 public || nonce || tag || ciphertext, AES-256-GCM keyed by
// HKDF-SHA256(32 zero bytes, info "apush-v2"), AAD "apush-v2") around the
// summary, inside apushd's body {"v":2,"kind","t","enc"}, and that body
// encrypted for the subscription as RFC 8291 aes128gcm (the connector
// decrypts it with the keys it gave the app's onNewEndpoint).
import crypto from 'node:crypto'

const [p256dh, auth, envelopeKey, tag, summary] = process.argv.slice(2)
if (!summary) {
  console.error('usage: node push.mjs <p256dh> <auth> <envelope_key> <tag> <summary-json>')
  process.exit(2)
}
const b64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function seal(json, recipientB64) {
  const AAD = Buffer.from('apush-v2')
  const raw = Buffer.from(recipientB64, 'base64')
  const spki = Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw])
  const recipient = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' })
  const eph = crypto.generateKeyPairSync('x25519')
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: recipient })
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.alloc(32), AAD, 32))
  const nonce = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(AAD)
  const ct = Buffer.concat([c.update(Buffer.from(json)), c.final()])
  const ephRaw = eph.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return Buffer.concat([Buffer.from([1]), ephRaw, nonce, c.getAuthTag(), ct]).toString('base64')
}

function webpush(plain, uaPublic, authSecret) {
  const as = crypto.createECDH('prime256v1')
  const asPublic = as.generateKeys()
  const ecdh = as.computeSecret(uaPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdh, authSecret, keyInfo, 32))
  const salt = crypto.randomBytes(16)
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const ct = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()])
  const rs = Buffer.alloc(4)
  rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct])
}

const kind = JSON.parse(summary).kind
const body = JSON.stringify({ v: 2, kind: kind === 'call' || kind === 'sealed' ? kind : 'chat', t: tag, enc: seal(summary, envelopeKey) })
process.stdout.write(webpush(Buffer.from(body), b64url(p256dh), b64url(auth)).toString('base64') + '\n')
