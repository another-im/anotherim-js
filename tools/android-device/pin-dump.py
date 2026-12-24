#!/usr/bin/env python3
"""The app PIN against a dump of the app's files (docs/android-pin.md).

    pin-dump.py <dump directory> [the right PIN]

Reads no_backup/pin-key.sealed out of a copy of the app's data directory
and tries to open the messages' key with everything the files give: the
salt, the rounds, the ciphertext, and (to make the point) the RIGHT PIN.
What the files do not hold is Kp, the HMAC key inside the Keystore that
every round of the derivation goes through. So the script can only guess
what the hardware would have answered; it tries the answers an attacker
could compute (none, zeros, the PIN's own half, keys made from anything
found in the dump) and reports whether any opens the wrap.

Exit 0: nothing opened (what the design promises). Exit 1: the wrap
opened, with which guess. Exit 2: no wrap in the dump.
"""
import hashlib, hmac, os, struct, sys

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:  # pragma: no cover
    AESGCM = None

AAD = b"another.im store pin wrap v1"
LABEL = b"another.im store pin kek v1"
HEADER = 1 + 2 + 4 + 16


def find(root, name):
    for d, _, files in os.walk(root):
        if name in files:
            return os.path.join(d, name)
    return None


def opens(kek, blob):
    iv, ct = blob[HEADER:HEADER + 12], blob[HEADER + 12:]
    try:
        return AESGCM(kek).decrypt(iv, ct, AAD + blob[:HEADER])
    except Exception:
        return None


def self_test():
    """The control: a wrap made here the way PinUnlock.kt makes one opens with Kp, and only with it."""
    kp, salt, iv, k2, pin, rounds, iterations = os.urandom(32), os.urandom(16), os.urandom(12), os.urandom(32), "314159", 7, 50
    head = struct.pack(">BHI", 1, rounds, iterations) + salt
    s = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, iterations, 32)
    h = s
    for _ in range(rounds):
        h = hmac.new(kp, h, "sha256").digest()
    kek = hmac.new(s, LABEL + h, "sha256").digest()
    blob = head + iv + AESGCM(kek).encrypt(iv, k2, AAD + head)
    assert opens(kek, blob) == k2, "the control wrap does not open with its own key"
    assert opens(hmac.new(s, LABEL + s, "sha256").digest(), blob) is None
    print("self-test: a wrap made with a known hardware key opens with it and not without")
    return 0


def main():
    if AESGCM is None:
        print("pin-dump: python3-cryptography is needed", file=sys.stderr)
        return 3
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    root = sys.argv[1]
    pin = sys.argv[2] if len(sys.argv) > 2 else None
    path = find(root, "pin-key.sealed")
    if not path:
        print("pin-dump: no pin-key.sealed in the dump")
        return 2
    blob = open(path, "rb").read()
    version, rounds, iterations = struct.unpack(">BHI", blob[:7])
    salt = blob[7:23]
    print(f"wrap: {path}\n  {len(blob)} bytes, Keystore entry {version}, {rounds} hardware rounds, PBKDF2 x{iterations}")

    # Every byte string of 32 bytes or less found whole in a small file of the dump is a candidate for Kp.
    found = [b"", bytes(32)]
    for d, _, files in os.walk(root):
        for f in files:
            p = os.path.join(d, f)
            try:
                if os.path.getsize(p) <= 4096:
                    data = open(p, "rb").read()
                    found += [data[i:i + 32] for i in range(0, max(1, len(data) - 31))][:4096]
            except OSError:
                pass
    found = list(dict.fromkeys(found))
    pins = [pin] if pin else [f"{n:06d}" for n in range(0, 1000000, 9973)]
    tried = 0
    for p in pins:
        s = hashlib.pbkdf2_hmac("sha256", p.encode(), salt, iterations, 32)
        guesses = [("the PIN's half alone as the key", s), ("no hardware rounds", hmac.new(s, LABEL + s, "sha256").digest())]
        for kp in found:
            h = s
            # A Keystore the attacker makes up: at most 64 rounds are tried per made-up key, and the real count.
            for n in sorted({1, rounds} if rounds <= 4096 else {1}):
                h = s
                for _ in range(n):
                    h = hmac.new(kp, h, "sha256").digest()
                guesses.append((f"a made-up hardware key ({len(kp)} bytes from the dump), {n} rounds", hmac.new(s, LABEL + h, "sha256").digest()))
        for why, kek in guesses:
            tried += 1
            k2 = opens(kek, blob)
            if k2 is not None:
                print(f"OPENED with PIN {p}: {why}")
                return 1
    what = f"the right PIN ({pin})" if pin else f"{len(pins)} PINs"
    print(f"nothing opened: {tried} keys tried with {what} and {len(found)} candidates for the hardware key taken from the dump's files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
