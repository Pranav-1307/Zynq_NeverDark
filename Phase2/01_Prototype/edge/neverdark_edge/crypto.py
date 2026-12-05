"""
Signing, canonical JSON and the hash-chained audit log.

ECDSA P-256 with SHA-256 is used because every browser's Web Crypto API
supports it, so the web prototype can sign and verify exactly the same
messages as this Python edge controller. Signatures are raw r||s (64 bytes),
base64url encoded, which is also the Web Crypto format.
"""
from __future__ import annotations

import base64
import hashlib
import json

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import (
    decode_dss_signature,
    encode_dss_signature,
)


def _ints_only(obj):
    """Signed messages carry integers only (W, Wh, minutes, epoch seconds), so
    Python and JavaScript serialise numbers identically."""
    if isinstance(obj, bool) or obj is None or isinstance(obj, (int, str)):
        return obj
    if isinstance(obj, float):
        if obj.is_integer():
            return int(obj)
        raise ValueError(f"non-integer number in signed message: {obj!r}")
    if isinstance(obj, dict):
        return {str(k): _ints_only(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_ints_only(v) for v in obj]
    raise TypeError(f"unsupported type in signed message: {type(obj).__name__}")


def canonical(obj) -> bytes:
    """Deterministic JSON: sorted keys, no spaces, UTF-8, integers only."""
    return json.dumps(_ints_only(obj), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


class KeyPair:
    def __init__(self, private_key: ec.EllipticCurvePrivateKey | None = None, label: str = ""):
        self.private_key = private_key or ec.generate_private_key(ec.SECP256R1())
        self.label = label

    @classmethod
    def from_seed(cls, seed: str, label: str = "") -> "KeyPair":
        """Deterministic key for demos and test vectors (never for production)."""
        n = int("FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551", 16)
        d = int.from_bytes(hashlib.sha256(seed.encode()).digest(), "big") % (n - 1) + 1
        return cls(ec.derive_private_key(d, ec.SECP256R1()), label)

    def public_jwk(self) -> dict:
        nums = self.private_key.public_key().public_numbers()
        return {"kty": "EC", "crv": "P-256",
                "x": b64u(nums.x.to_bytes(32, "big")), "y": b64u(nums.y.to_bytes(32, "big"))}

    def private_jwk(self) -> dict:
        jwk = self.public_jwk()
        jwk["d"] = b64u(self.private_key.private_numbers().private_value.to_bytes(32, "big"))
        return jwk

    def sign(self, payload: dict) -> str:
        der = self.private_key.sign(canonical(payload), ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(der)
        return b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


def public_key_from_jwk(jwk: dict) -> ec.EllipticCurvePublicKey:
    x = int.from_bytes(unb64u(jwk["x"]), "big")
    y = int.from_bytes(unb64u(jwk["y"]), "big")
    return ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()


def verify(jwk: dict, payload: dict, sig_b64u: str) -> bool:
    try:
        raw = unb64u(sig_b64u)
        if len(raw) != 64:
            return False
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        public_key_from_jwk(jwk).verify(der, canonical(payload), ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, KeyError):
        return False


def pem_public(jwk: dict) -> str:
    return public_key_from_jwk(jwk).public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


GENESIS = "0" * 64


class Ledger:
    """Append-only, hash-chained command and event log.

    Each entry stores the hash of the previous entry, so editing or deleting
    any past entry breaks every hash after it. The ward committee can verify
    the chain with nothing but SHA-256.
    """

    def __init__(self):
        self.entries: list[dict] = []

    @property
    def head(self) -> str:
        return self.entries[-1]["hash"] if self.entries else GENESIS

    def append(self, t: str, kind: str, data: dict) -> dict:
        body = {"seq": len(self.entries), "t": t, "kind": kind, "data": data, "prev": self.head}
        entry = dict(body, hash=sha256_hex(canonical(body)))
        self.entries.append(entry)
        return entry

    @staticmethod
    def verify_chain(entries: list[dict]) -> tuple[bool, int | None]:
        """Returns (ok, index of first bad entry)."""
        prev = GENESIS
        for i, e in enumerate(entries):
            body = {k: e[k] for k in ("seq", "t", "kind", "data", "prev")}
            if e["prev"] != prev or e["seq"] != i or sha256_hex(canonical(body)) != e["hash"]:
                return False, i
            prev = e["hash"]
        return True, None
