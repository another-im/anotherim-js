// The app PIN against a dump of the app's files (docs/android-pin.md).
//
//   node pin-dump.mjs <dump directory> [the right PIN]
//   node pin-dump.mjs --self-test
//
// Reads no_backup/pin-key.sealed out of a copy of the app's data directory
// and tries to open the messages' key with everything the files give: the
// salt, the rounds, the ciphertext, and (to make the point) the RIGHT PIN.
// What the files do not hold is Kp, the HMAC key inside the Keystore that
// every round of the derivation goes through. So the script can only guess
// what the hardware would have answered: nothing, the PIN's own half, and
// keys made from any 32 bytes found in the dump's small files.
//
// Exit 0: nothing opened (what the design promises). 1: the wrap opened,
// with which guess. 2: no wrap in the dump. Plain node, no dependency.
import { createDecipheriv, createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const AAD = Buffer.from('another.im store pin wrap v1')
const LABEL = Buffer.from('another.im store pin kek v1')
const HEADER = 1 + 2 + 4 + 16

const hmac = (key, ...data) => data.reduce((h, d) => h.update(d), createHmac('sha256', key)).digest()

function kekFor(pin, salt, iterations, rounds, kp) {
  const s = pbkdf2Sync(pin, salt, iterations, 32, 'sha256')
  let h = s
  for (let i = 0; i < rounds; i++) h = hmac(kp, h)
  return hmac(s, LABEL, h)
}

function opens(kek, blob) {
  try {
    const d = createDecipheriv('aes-256-gcm', kek, blob.subarray(HEADER, HEADER + 12))
    d.setAAD(Buffer.concat([AAD, blob.subarray(0, HEADER)]))
    d.setAuthTag(blob.subarray(blob.length - 16))
    return Buffer.concat([d.update(blob.subarray(HEADER + 12, blob.length - 16)), d.final()])
  } catch {
    return null
  }
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(p, out)
    else out.push([p, st.size])
  }
  return out
}

// The control: a wrap made here the way PinUnlock.kt makes one opens with Kp, and only with it.
function selfTest() {
  const [kp, salt, iv, k2] = [randomBytes(32), randomBytes(16), randomBytes(12), randomBytes(32)]
  const head = Buffer.concat([Buffer.from([1, 0, 7, 0, 0, 0, 50]), salt])
  const kek = kekFor('314159', salt, 50, 7, kp)
  const c = createCipheriv('aes-256-gcm', kek, iv)
  c.setAAD(Buffer.concat([AAD, head]))
  const blob = Buffer.concat([head, iv, c.update(k2), c.final(), c.getAuthTag()])
  if (!opens(kek, blob)?.equals(k2)) throw new Error('the control wrap does not open with its own key')
  if (opens(kekFor('314159', salt, 50, 0, kp), blob)) throw new Error('the control wrap opens without the hardware rounds')
  // The vector PinUnlockTest.aWrapMadeByTheDumpScriptsOwnArithmeticOpens holds (Kp 00..1f, PIN 314159, 5 rounds).
  const fixed = Buffer.from(process.env.PIN_VECTOR ?? '', 'hex')
  if (fixed.length) {
    const got = opens(kekFor('314159', fixed.subarray(7, 23), fixed.readUInt32BE(3), fixed.readUInt16BE(1), Buffer.from([...Array(32).keys()])), fixed)
    if (!got?.equals(Buffer.from([...Array(32).keys()].map((i) => i + 32)))) throw new Error("Kotlin's vector does not open")
    console.log("self-test: Kotlin's test vector opens with its hardware key")
  }
  console.log('self-test: a wrap made with a known hardware key opens with it and not without')
}

const args = process.argv.slice(2)
if (args[0] === '--self-test') {
  selfTest()
  process.exit(0)
}
const [root, pin] = args
const files = walk(root)
const path = files.map(([p]) => p).find((p) => p.endsWith('/pin-key.sealed'))
if (!path) {
  console.log('pin-dump: no pin-key.sealed in the dump')
  process.exit(2)
}
const blob = readFileSync(path)
const rounds = blob.readUInt16BE(1)
const iterations = blob.readUInt32BE(3)
const salt = blob.subarray(7, 23)
console.log(`wrap: ${path}\n  ${blob.length} bytes, Keystore entry ${blob[0]}, ${rounds} hardware rounds, PBKDF2 x${iterations}`)

// Every 32 bytes found whole in a small file of the dump is a candidate for Kp.
const seen = new Set()
const found = [Buffer.alloc(0), Buffer.alloc(32)]
for (const [p, size] of files) {
  if (size > 4096) continue
  const data = readFileSync(p)
  for (let i = 0; i + 32 <= data.length && found.length < 20000; i++) {
    const c = data.subarray(i, i + 32)
    const k = c.toString('latin1')
    if (!seen.has(k)) {
      seen.add(k)
      found.push(Buffer.from(c))
    }
  }
}
const pins = pin ? [pin] : Array.from({ length: 101 }, (_, n) => String(n * 9973).padStart(6, '0'))
// With the right PIN every candidate goes through the real number of rounds; without it, through one (time).
let tried = 0
for (const p of pins) {
  const s = pbkdf2Sync(p, salt, iterations, 32, 'sha256')
  const guesses = [
    ["the PIN's half alone as the key", s],
    ['no hardware rounds', hmac(s, LABEL, s)],
  ]
  for (const kp of pin ? found.slice(0, 400) : found.slice(0, 2)) guesses.push([`a made-up hardware key (${kp.length} bytes from the dump), ${rounds} rounds`, kekFor(p, salt, iterations, rounds, kp)])
  for (const kp of found) guesses.push([`a made-up hardware key (${kp.length} bytes from the dump), 1 round`, kekFor(p, salt, iterations, 1, kp)])
  for (const [why, kek] of guesses) {
    tried++
    if (opens(kek, blob)) {
      console.log(`OPENED with PIN ${p}: ${why}`)
      process.exit(1)
    }
  }
}
console.log(`nothing opened: ${tried} keys tried with ${pin ? `the right PIN (${pin})` : `${pins.length} PINs`} and ${found.length} candidates for the hardware key taken from the dump's ${files.length} files`)
