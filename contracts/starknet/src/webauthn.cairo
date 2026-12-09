//! WebAuthn assertion check for a 32-byte challenge, as browsers produce it.
use core::sha256::compute_sha256_byte_array;
use starknet::secp256_trait::{Secp256Trait, is_valid_signature};
use starknet::secp256r1::Secp256r1Point;
use super::WebAuthnSignature;

/// sha256 digest words to a u256 (big-endian).
fn words_to_u256(w: [u32; 8]) -> u256 {
    let [a, b, c, d, e, f, g, h] = w;
    let high: u128 = a.into() * 0x1000000000000000000000000 + b.into() * 0x10000000000000000 + c.into() * 0x100000000 + d.into();
    let low: u128 = e.into() * 0x1000000000000000000000000 + f.into() * 0x10000000000000000 + g.into() * 0x100000000 + h.into();
    u256 { low, high }
}

fn append_u256_be(ref out: ByteArray, v: u256) {
    out.append_word(v.high.into(), 16);
    out.append_word(v.low.into(), 16);
}

/// base64url (no padding) of 32 bytes: 43 characters.
pub fn b64url_32(v: u256) -> ByteArray {
    let table: ByteArray = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut bytes: ByteArray = "";
    append_u256_be(ref bytes, v);
    let mut out: ByteArray = "";
    let mut i: usize = 0;
    while i < 32 {
        let b0: u32 = bytes.at(i).unwrap().into();
        let b1: u32 = if i + 1 < 32 { bytes.at(i + 1).unwrap().into() } else { 0 };
        let b2: u32 = if i + 2 < 32 { bytes.at(i + 2).unwrap().into() } else { 0 };
        let n = b0 * 0x10000 + b1 * 0x100 + b2;
        let chars = if i + 2 < 32 { 4 } else { 3 }; // the last group has 2 bytes: 3 characters
        let mut k: u32 = 0;
        while k < chars {
            let shift: u32 = 18 - 6 * k;
            let mut d: u32 = n;
            let mut j: u32 = 0;
            while j < shift {
                d = d / 2;
                j += 1;
            };
            out.append_byte(table.at((d % 64).try_into().unwrap()).unwrap());
            k += 1;
        };
        i += 3;
    };
    out
}

pub fn contains(hay: @ByteArray, needle: @ByteArray) -> bool {
    let n = needle.len();
    let h = hay.len();
    if n > h {
        return false;
    }
    let mut i: usize = 0;
    while i + n <= h {
        let mut j: usize = 0;
        while j < n && hay.at(i + j).unwrap() == needle.at(j).unwrap() {
            j += 1;
        };
        if j == n {
            return true;
        }
        i += 1;
    };
    false
}

/// sha256("KLYRO_JOINT_V1" || hashes[0] || ... || hashes[n-1]), each as 32 bytes big-endian: the
/// challenge of one passkey assertion that authorizes several accounts of a wallet at once (Stellar,
/// Starknet, any chain added later), each hash computed by that account's own rules.
pub fn joint_challenge(hashes: Span<u256>) -> u256 {
    let mut b: ByteArray = "KLYRO_JOINT_V1";
    for h in hashes {
        append_u256_be(ref b, *h);
    };
    words_to_u256(compute_sha256_byte_array(@b))
}

/// True when `sig` is a user-verified WebAuthn assertion over `challenge` by key (x, y) for the relying party.
pub fn verify(challenge: u256, sig: @WebAuthnSignature, x: u256, y: u256, rp_id_hash: u256) -> bool {
    let ad = sig.authenticator_data;
    if ad.len() < 37 {
        return false;
    }
    // rpIdHash: the first 32 bytes.
    let mut rp: ByteArray = "";
    append_u256_be(ref rp, rp_id_hash);
    let mut i: usize = 0;
    while i < 32 {
        if ad.at(i).unwrap() != rp.at(i).unwrap() {
            return false;
        }
        i += 1;
    };
    // Flags: user present (0x01) and user verified (0x04).
    let flags: u8 = ad.at(32).unwrap();
    if flags & 0x01 == 0 || flags & 0x04 == 0 {
        return false;
    }
    let cd = sig.client_data_json;
    if !contains(cd, @"\"type\":\"webauthn.get\"") {
        return false;
    }
    let mut needle: ByteArray = "\"challenge\":\"";
    needle.append(@b64url_32(challenge));
    needle.append(@"\"");
    if !contains(cd, @needle) {
        return false;
    }
    let mut signed: ByteArray = ad.clone();
    append_u256_be(ref signed, words_to_u256(compute_sha256_byte_array(cd)));
    let digest = words_to_u256(compute_sha256_byte_array(@signed));
    let key = match Secp256Trait::<Secp256r1Point>::secp256_ec_new_syscall(x, y) {
        Result::Ok(Option::Some(p)) => p,
        _ => { return false; },
    };
    is_valid_signature::<Secp256r1Point>(digest, *sig.r, *sig.s, key)
}
