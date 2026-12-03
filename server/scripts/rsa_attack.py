#!/usr/bin/env python3
"""Offline bounded RSA quick-attack worker for anvil-ctf.

Reads a JSON payload from stdin and writes a single JSON result object to stdout.
Uses pycryptodome when available and falls back cleanly to Python stdlib math/pow.
"""

from __future__ import annotations

import json
import math
import sys
import time
from typing import Any

if hasattr(sys, "set_int_max_str_digits"):
    sys.set_int_max_str_digits(20_000)

try:
    from Crypto.Util.number import long_to_bytes as _crypto_long_to_bytes

    HAS_PYCRYPTODOME = True
except ImportError:
    _crypto_long_to_bytes = None
    HAS_PYCRYPTODOME = False

VALID_ATTACKS = {
    "auto",
    "direct",
    "common_modulus",
    "low_e",
    "wiener",
    "trial_division",
    "fermat",
    "pollard_rho",
}


def long_to_bytes_compat(value: int) -> bytes:
    """Convert non-negative integer to big-endian bytes with stdlib fallback."""
    if value <= 0:
        return b"\x00"
    if _crypto_long_to_bytes is not None:
        return _crypto_long_to_bytes(value)
    length = (value.bit_length() + 7) // 8
    return value.to_bytes(length, "big")


def parse_int(raw: Any, name: str) -> int | None:
    """Parse decimal or 0x-prefixed hex integer from JSON input."""
    if raw is None:
        return None
    if isinstance(raw, bool):
        raise ValueError(f"Field '{name}' must be an integer or numeric string")
    if isinstance(raw, int):
        if raw < 0:
            raise ValueError(f"Field '{name}' must be non-negative")
        return raw
    if not isinstance(raw, str):
        raise ValueError(f"Field '{name}' must be an integer or string")
    cleaned = raw.strip().replace("_", "").replace(" ", "")
    if not cleaned:
        return None
    if len(cleaned) > 10_000:
        raise ValueError(f"Field '{name}' exceeds maximum digit length (10000)")
    try:
        if cleaned.lower().startswith("0x"):
            val = int(cleaned, 16)
        else:
            val = int(cleaned, 10)
    except ValueError as exc:
        raise ValueError(f"Field '{name}' is not valid decimal or 0x hex") from exc
    if val < 0:
        raise ValueError(f"Field '{name}' must be non-negative")
    return val


def egcd(a: int, b: int) -> tuple[int, int, int]:
    """Iterative extended Euclidean algorithm returning (gcd, x, y)."""
    old_r, r = a, b
    old_s, s = 1, 0
    old_t, t = 0, 1
    while r != 0:
        quotient = old_r // r
        old_r, r = r, old_r - quotient * r
        old_s, s = s, old_s - quotient * s
        old_t, t = t, old_t - quotient * t
    return old_r, old_s, old_t


def exact_eth_root(y: int, e: int) -> tuple[int, bool]:
    """Compute exact integer e-th root using math.isqrt / binary search."""
    if y < 0 or e < 1:
        return 0, False
    if y in (0, 1) or e == 1:
        return y, True
    if e == 2:
        root = math.isqrt(y)
        return root, root * root == y

    bits = y.bit_length()
    low = 1 << max(0, (bits - 1) // e)
    high = (1 << ((bits + e - 1) // e)) + 1
    while low <= high:
        mid = (low + high) // 2
        power = pow(mid, e)
        if power == y:
            return mid, True
        if power < y:
            low = mid + 1
        else:
            high = mid - 1
    return 0, False


def is_probable_prime(n: int) -> bool:
    """Deterministic/strong Miller-Rabin primality test."""
    if n < 2:
        return False
    small_primes = (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37)
    for p in small_primes:
        if n == p:
            return True
        if n % p == 0:
            return False

    d = n - 1
    s = 0
    while d % 2 == 0:
        d //= 2
        s += 1

    for base in small_primes:
        if base >= n:
            break
        x = pow(base, d, n)
        if x == 1 or x == n - 1:
            continue
        composite = True
        for _ in range(s - 1):
            x = pow(x, 2, n)
            if x == n - 1:
                composite = False
                break
        if composite:
            return False
    return True


def small_primes_up_to(limit: int) -> list[int]:
    """Generate primes up to limit via compact bytearray sieve."""
    if limit < 2:
        return []
    sieve = bytearray(b"\x01") * (limit + 1)
    sieve[0:2] = b"\x00\x00"
    bound = math.isqrt(limit)
    for i in range(2, bound + 1):
        if sieve[i]:
            start = i * i
            sieve[start : limit + 1 : i] = b"\x00" * (((limit - start) // i) + 1)
    return [idx for idx, is_p in enumerate(sieve) if is_p]


def decrypt_from_factors(
    factors: dict[int, int],
    e: int,
    c: int,
    n: int,
) -> tuple[int, int | None, str]:
    """Compute phi(n), d, and plaintext m given prime factorization of n."""
    phi = 1
    for prime, exp in factors.items():
        phi *= (prime - 1) * pow(prime, exp - 1)

    g = math.gcd(e, phi)
    if g == 1:
        d = pow(e, -1, phi)
        m = pow(c, d, n)
        return m, d, "standard modular inverse"

    if g <= 64:
        e_reduced = e // g
        d_reduced = pow(e_reduced, -1, phi)
        m_pow_g = pow(c, d_reduced, n)
        root, ok = exact_eth_root(m_pow_g, g)
        if ok and pow(root, e, n) == c % n:
            return root, None, f"reduced exponent gcd(e, phi)={g} + exact root"

    raise ValueError(f"gcd(e, phi) = {g} is not coprime")


def format_plaintext_payload(m: int) -> dict[str, Any]:
    """Format recovered integer plaintext in decimal, hex, UTF-8, and ASCII preview."""
    raw = long_to_bytes_compat(m)
    hex_str = raw.hex()
    utf8_preview = raw.decode("utf-8", errors="replace")
    ascii_chars: list[str] = []
    printable = 0
    for byte in raw:
        if 0x20 <= byte <= 0x7E:
            ascii_chars.append(chr(byte))
            printable += 1
        elif byte in (0x09, 0x0A, 0x0D):
            ascii_chars.append(chr(byte))
            printable += 1
        else:
            ascii_chars.append(".")
    ratio = round(printable / max(1, len(raw)), 3)
    return {
        "mDecimal": str(m),
        "mHex": f"0x{hex_str}",
        "byteLength": len(raw),
        "utf8Preview": utf8_preview,
        "asciiPreview": "".join(ascii_chars),
        "printableRatio": ratio,
    }


def attack_direct(
    n: int | None,
    e: int,
    c: int,
    p: int | None,
    q: int | None,
    dp: int | None,
    deadline: float,
) -> dict[str, Any]:
    """Direct decryption using supplied p, q, or dp."""
    if p is not None and q is not None:
        if p < 2 or q < 2:
            return {"ok": False, "detail": "Supplied primes must be >= 2"}
        effective_n = p * q if n is None else n
        if effective_n != p * q:
            return {"ok": False, "detail": "Supplied p * q does not equal n"}
        factors: dict[int, int] = {p: 1}
        factors[q] = factors.get(q, 0) + 1
        m, d, note = decrypt_from_factors(factors, e, c, effective_n)
        return {
            "ok": True,
            "m": m,
            "p": p,
            "q": q,
            "d": d,
            "detail": f"Direct decryption with p, q ({note})",
        }

    if n is not None and p is not None and p > 1 and n % p == 0:
        derived_q = n // p
        factors = {p: 1}
        factors[derived_q] = factors.get(derived_q, 0) + 1
        m, d, note = decrypt_from_factors(factors, e, c, n)
        return {
            "ok": True,
            "m": m,
            "p": p,
            "q": derived_q,
            "d": d,
            "detail": f"Derived q = n / p ({note})",
        }

    if n is not None and q is not None and q > 1 and n % q == 0:
        derived_p = n // q
        factors = {derived_p: 1}
        factors[q] = factors.get(q, 0) + 1
        m, d, note = decrypt_from_factors(factors, e, c, n)
        return {
            "ok": True,
            "m": m,
            "p": derived_p,
            "q": q,
            "d": d,
            "detail": f"Derived p = n / q ({note})",
        }

    if dp is not None:
        if p is not None and p > 1 and q is None and n is None:
            m_p = pow(c, dp, p)
            return {
                "ok": True,
                "m": m_p,
                "p": p,
                "detail": "Direct mod-p CRT decryption using dp (m mod p)",
            }
        if n is not None and n > 2:
            if e <= 1 or dp <= 0:
                return {"ok": False, "detail": "dp recovery requires e > 1 and dp > 0"}
            ed_minus_1 = e * dp - 1
            if ed_minus_1 <= 0:
                return {"ok": False, "detail": "Invalid e * dp - 1"}
            cap = min(e, 200_000)
            for k in range(1, cap + 1):
                if (k & 1023) == 0 and time.monotonic() >= deadline:
                    return {"ok": False, "detail": "Timed out during dp prime recovery"}
                if ed_minus_1 % k != 0:
                    continue
                p_cand = (ed_minus_1 // k) + 1
                if p_cand > 1 and n % p_cand == 0:
                    q_cand = n // p_cand
                    factors = {p_cand: 1}
                    factors[q_cand] = factors.get(q_cand, 0) + 1
                    m, d, note = decrypt_from_factors(factors, e, c, n)
                    return {
                        "ok": True,
                        "m": m,
                        "p": p_cand,
                        "q": q_cand,
                        "d": d,
                        "detail": f"Recovered p, q from leaked dp at k={k} ({note})",
                    }
            return {"ok": False, "detail": f"No divisor found from dp within k <= {cap}"}

    return {"ok": False, "detail": "Requires p/q or dp parameter"}


def attack_common_modulus(
    n: int,
    e1: int,
    c1: int,
    e2: int | None,
    c2: int | None,
) -> dict[str, Any]:
    """Common modulus attack when same plaintext is encrypted under coprime e1, e2."""
    if e2 is None or c2 is None:
        return {"ok": False, "detail": "Requires second pair (e2, c2)"}
    if n < 3:
        return {"ok": False, "detail": "Modulus n must be >= 3"}

    for cand_c in (c1, c2):
        g_c = math.gcd(cand_c, n)
        if 1 < g_c < n:
            other = n // g_c
            factors = {g_c: 1}
            factors[other] = factors.get(other, 0) + 1
            m, d, note = decrypt_from_factors(factors, e1, c1, n)
            return {
                "ok": True,
                "m": m,
                "p": g_c,
                "q": other,
                "d": d,
                "detail": f"Factored n via gcd(c, n) ({note})",
            }

    g, s1, s2 = egcd(e1, e2)
    if g != 1:
        return {"ok": False, "detail": f"Exponents not coprime: gcd(e1, e2) = {g}"}

    if s1 < 0:
        c1_inv = pow(c1, -1, n)
        part1 = pow(c1_inv, -s1, n)
    else:
        part1 = pow(c1, s1, n)

    if s2 < 0:
        c2_inv = pow(c2, -1, n)
        part2 = pow(c2_inv, -s2, n)
    else:
        part2 = pow(c2, s2, n)

    m = (part1 * part2) % n
    if pow(m, e1, n) != c1 % n or pow(m, e2, n) != c2 % n:
        return {"ok": False, "detail": "Common modulus check failed (different plaintexts?)"}
    return {
        "ok": True,
        "m": m,
        "detail": f"Recovered m via Bezout identity (s1={s1}, s2={s2})",
    }


def attack_low_e(n: int, e: int, c: int, deadline: float) -> dict[str, Any]:
    """Low public exponent exact e-th root attack with small k*n wrap check."""
    if e < 1:
        return {"ok": False, "detail": "Exponent e must be >= 1"}
    if e > 65:
        return {"ok": False, "detail": "Skipped (e > 65)"}
    if e == 1:
        return {"ok": True, "m": c % n, "detail": "Trivial e = 1"}

    c_mod = c % n
    root, ok = exact_eth_root(c_mod, e)
    if ok and pow(root, e, n) == c_mod:
        return {"ok": True, "m": root, "detail": f"Exact {e}-th root (m^e < n, k=0)"}

    if e <= 17:
        max_k = 5_000
        for k in range(1, max_k + 1):
            if (k & 255) == 0 and time.monotonic() >= deadline:
                return {"ok": False, "detail": f"Timed out checking k*n up to k={k}"}
            root, ok = exact_eth_root(c_mod + k * n, e)
            if ok and pow(root, e, n) == c_mod:
                return {
                    "ok": True,
                    "m": root,
                    "detail": f"Exact {e}-th root of c + {k}*n",
                }
        return {"ok": False, "detail": f"No exact root for k <= {max_k}"}

    return {"ok": False, "detail": "No exact e-th root for k = 0"}


def attack_wiener(n: int, e: int, c: int, deadline: float) -> dict[str, Any]:
    """Wiener's continued-fraction attack against small private exponent d."""
    if e <= 1 or n < 6:
        return {"ok": False, "detail": "Invalid n or e for Wiener attack"}

    a_num, a_den = e, n
    h_prev, h_curr = 0, 1
    k_prev, k_curr = 1, 0
    steps = 0

    while a_den != 0:
        steps += 1
        if (steps & 127) == 0 and time.monotonic() >= deadline:
            return {"ok": False, "detail": "Timed out during continued fraction expansion"}
        q_cf = a_num // a_den
        a_num, a_den = a_den, a_num - q_cf * a_den

        h_next = q_cf * h_curr + h_prev
        k_next = q_cf * k_curr + k_prev
        h_prev, h_curr = h_curr, h_next
        k_prev, k_curr = k_curr, k_next

        k_cand = h_curr
        d_cand = k_curr
        if k_cand <= 0 or d_cand <= 0 or d_cand % 2 == 0:
            continue
        ed_minus_1 = e * d_cand - 1
        if ed_minus_1 % k_cand != 0:
            continue
        phi = ed_minus_1 // k_cand
        s = n - phi + 1
        disc = s * s - 4 * n
        if disc < 0:
            continue
        sq = math.isqrt(disc)
        if sq * sq != disc or (s + sq) % 2 != 0:
            continue
        p = (s + sq) // 2
        q = (s - sq) // 2
        if p > 1 and q > 1 and p * q == n:
            m = pow(c, d_cand, n)
            return {
                "ok": True,
                "m": m,
                "p": p,
                "q": q,
                "d": d_cand,
                "detail": f"Recovered small d ({d_cand.bit_length()} bits) via convergent #{steps}",
            }

    return {"ok": False, "detail": f"No valid convergent found across {steps} CF steps"}


def attack_trial_division(n: int, e: int, c: int, deadline: float) -> dict[str, Any]:
    """Trial division up to 100,000 plus gcd(c, n) check."""
    if n < 4:
        return {"ok": False, "detail": "Modulus too small"}

    g_c = math.gcd(c, n)
    if 1 < g_c < n:
        other = n // g_c
        if is_probable_prime(g_c) and is_probable_prime(other):
            factors = {g_c: 1}
            factors[other] = factors.get(other, 0) + 1
            m, d, note = decrypt_from_factors(factors, e, c, n)
            return {
                "ok": True,
                "m": m,
                "p": g_c,
                "q": other,
                "d": d,
                "detail": f"Shared factor gcd(c, n) ({note})",
            }

    rem = n
    factors: dict[int, int] = {}
    primes = small_primes_up_to(100_000)
    for idx, prime in enumerate(primes):
        if (idx & 1023) == 0 and time.monotonic() >= deadline:
            return {"ok": False, "detail": "Timed out during small-prime trial division"}
        if prime * prime > rem:
            break
        while rem % prime == 0:
            factors[prime] = factors.get(prime, 0) + 1
            rem //= prime

    if not factors:
        return {"ok": False, "detail": "No prime factor <= 100,000"}

    if rem > 1:
        if not is_probable_prime(rem):
            return {
                "ok": False,
                "detail": f"Found small factor(s) {list(factors.keys())}, but remaining {rem.bit_length()}-bit cofactor is composite",
            }
        factors[rem] = factors.get(rem, 0) + 1

    m, d, note = decrypt_from_factors(factors, e, c, n)
    ordered = sorted(factors.keys())
    return {
        "ok": True,
        "m": m,
        "p": ordered[0],
        "q": ordered[1] if len(ordered) == 2 else None,
        "d": d,
        "detail": f"Factored via trial division into {len(ordered)} prime(s) ({note})",
    }


def attack_fermat(n: int, e: int, c: int, deadline: float) -> dict[str, Any]:
    """Bounded Fermat factorization for close prime factors."""
    if n < 4:
        return {"ok": False, "detail": "Modulus too small"}
    if n % 2 == 0:
        p, q = 2, n // 2
        if is_probable_prime(q):
            m, d, note = decrypt_from_factors({p: 1, q: 1}, e, c, n)
            return {"ok": True, "m": m, "p": p, "q": q, "d": d, "detail": f"Even modulus ({note})"}
        return {"ok": False, "detail": "Even modulus with composite cofactor"}

    a = math.isqrt(n)
    if a * a < n:
        a += 1
    max_iters = 200_000
    for step in range(max_iters):
        if (step & 2047) == 0 and time.monotonic() >= deadline:
            return {"ok": False, "detail": f"Timed out after {step} Fermat steps"}
        b2 = a * a - n
        b = math.isqrt(b2)
        if b * b == b2:
            p = a - b
            q = a + b
            if p > 1 and q > 1 and p * q == n:
                factors = {p: 1}
                factors[q] = factors.get(q, 0) + 1
                m, d, note = decrypt_from_factors(factors, e, c, n)
                return {
                    "ok": True,
                    "m": m,
                    "p": p,
                    "q": q,
                    "d": d,
                    "detail": f"Fermat factorization succeeded in {step + 1} step(s) ({note})",
                }
        a += 1

    return {"ok": False, "detail": f"No factor found within {max_iters} Fermat steps"}


def _brent_rho_factor(num: int, max_steps: int, deadline: float) -> tuple[int | None, int]:
    """Find a non-trivial factor of composite num using Brent's cycle detection."""
    if num % 2 == 0:
        return 2, 1
    steps = 0
    for c_poly in (1, 2, 3, 5, 7):
        y = 2
        r = 1
        q = 1
        g = 1
        x = y
        ys = y
        while g == 1:
            x = y
            for _ in range(r):
                y = (y * y + c_poly) % num
            k = 0
            while k < r and g == 1:
                ys = y
                batch = min(128, r - k)
                for _ in range(batch):
                    y = (y * y + c_poly) % num
                    q = (q * abs(x - y)) % num
                    steps += 1
                if time.monotonic() >= deadline or steps >= max_steps:
                    return None, steps
                g = math.gcd(q, num)
                k += batch
            r *= 2

        if g == num:
            while True:
                ys = (ys * ys + c_poly) % num
                g = math.gcd(abs(x - ys), num)
                steps += 1
                if g > 1 or steps >= max_steps or time.monotonic() >= deadline:
                    break
        if 1 < g < num:
            return g, steps
    return None, steps


def attack_pollard_rho(n: int, e: int, c: int, deadline: float) -> dict[str, Any]:
    """Bounded Brent Pollard's rho factorization."""
    if n < 4 or is_probable_prime(n):
        return {"ok": False, "detail": "Modulus is prime or too small"}

    max_total_steps = 150_000
    steps_used = 0
    factors: dict[int, int] = {}
    queue: list[int] = [n]
    depth = 0

    while queue and depth < 16:
        depth += 1
        curr = queue.pop()
        if curr <= 1:
            continue
        if is_probable_prime(curr):
            factors[curr] = factors.get(curr, 0) + 1
            continue
        remaining_steps = max_total_steps - steps_used
        if remaining_steps <= 0 or time.monotonic() >= deadline:
            return {"ok": False, "detail": f"Budget/timeout reached after {steps_used} steps"}
        divisor, used = _brent_rho_factor(curr, remaining_steps, deadline)
        steps_used += used
        if divisor is None:
            return {"ok": False, "detail": f"No factor found within {steps_used} Pollard rho steps"}
        queue.append(divisor)
        queue.append(curr // divisor)

    if queue:
        return {"ok": False, "detail": "Factorization exceeded composite depth limit"}

    m, d, note = decrypt_from_factors(factors, e, c, n)
    ordered = sorted(factors.keys())
    return {
        "ok": True,
        "m": m,
        "p": ordered[0],
        "q": ordered[1] if len(ordered) == 2 else None,
        "d": d,
        "detail": f"Factored via Brent Pollard rho in {steps_used} steps ({note})",
    }


def run_attack(payload: dict[str, Any]) -> dict[str, Any]:
    """Dispatch selected RSA attack(s) and return structured response JSON."""
    started = time.monotonic()

    attack_mode = str(payload.get("attack") or "auto").strip()
    if attack_mode not in VALID_ATTACKS:
        raise ValueError(f"Unsupported attack mode: {attack_mode}")

    raw_timeout = payload.get("timeoutSec", 7.0)
    try:
        timeout_sec = max(0.5, min(14.0, float(raw_timeout)))
    except (TypeError, ValueError) as exc:
        raise ValueError("timeoutSec must be a number") from exc
    deadline = started + timeout_sec

    n = parse_int(payload.get("n"), "n")
    e = parse_int(payload.get("e"), "e")
    c = parse_int(payload.get("c"), "c")
    p = parse_int(payload.get("p"), "p")
    q = parse_int(payload.get("q"), "q")
    dp = parse_int(payload.get("dp"), "dp")
    e2 = parse_int(payload.get("e2"), "e2")
    c2 = parse_int(payload.get("c2"), "c2")

    if e is None or c is None:
        raise ValueError("Fields 'e' and 'c' are required")
    if n is None and not (p is not None and q is not None) and not (p is not None and dp is not None):
        raise ValueError("Provide modulus 'n' (or both 'p' and 'q')")

    eff_n = n if n is not None else (p * q if p is not None and q is not None else None)
    attempts: list[dict[str, Any]] = []

    def try_step(name: str, fn: Any) -> dict[str, Any] | None:
        step_start = time.monotonic()
        try:
            res = fn()
        except Exception as exc:  # noqa: BLE001
            res = {"ok": False, "detail": str(exc)}
        step_ms = round((time.monotonic() - step_start) * 1000, 2)
        attempts.append({
            "attack": name,
            "success": bool(res.get("ok")),
            "detail": str(res.get("detail", "")),
            "durationMs": step_ms,
        })
        if res.get("ok"):
            return res
        return None

    has_direct_hints = any(val is not None for val in (p, q, dp))
    has_common_mod = e2 is not None and c2 is not None

    plan: list[str]
    if attack_mode == "auto":
        plan = []
        if has_direct_hints:
            plan.append("direct")
        if has_common_mod and eff_n is not None:
            plan.append("common_modulus")
        if eff_n is not None:
            plan.extend(["low_e", "wiener", "trial_division", "fermat", "pollard_rho"])
    else:
        plan = [attack_mode]

    winner: tuple[str, dict[str, Any]] | None = None
    for step_name in plan:
        if time.monotonic() >= deadline:
            attempts.append({
                "attack": step_name,
                "success": False,
                "detail": "Skipped (overall timeout budget reached)",
                "durationMs": 0,
            })
            break

        if step_name == "direct":
            hit = try_step("direct", lambda: attack_direct(eff_n, e, c, p, q, dp, deadline))
        elif step_name == "common_modulus":
            if eff_n is None:
                hit = try_step("common_modulus", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("common_modulus", lambda: attack_common_modulus(eff_n, e, c, e2, c2))
        elif step_name == "low_e":
            if eff_n is None:
                hit = try_step("low_e", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("low_e", lambda: attack_low_e(eff_n, e, c, deadline))
        elif step_name == "wiener":
            if eff_n is None:
                hit = try_step("wiener", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("wiener", lambda: attack_wiener(eff_n, e, c, deadline))
        elif step_name == "trial_division":
            if eff_n is None:
                hit = try_step("trial_division", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("trial_division", lambda: attack_trial_division(eff_n, e, c, deadline))
        elif step_name == "fermat":
            if eff_n is None:
                hit = try_step("fermat", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("fermat", lambda: attack_fermat(eff_n, e, c, deadline))
        elif step_name == "pollard_rho":
            if eff_n is None:
                hit = try_step("pollard_rho", lambda: {"ok": False, "detail": "Requires modulus n"})
            else:
                hit = try_step("pollard_rho", lambda: attack_pollard_rho(eff_n, e, c, deadline))
        else:
            hit = None

        if hit is not None:
            winner = (step_name, hit)
            break

    total_ms = round((time.monotonic() - started) * 1000, 2)
    base_meta = {
        "installed": True,
        "usedPycryptodome": HAS_PYCRYPTODOME,
        "modulusBits": eff_n.bit_length() if eff_n is not None else None,
        "durationMs": total_ms,
        "attempts": attempts,
    }

    if winner is None:
        return {
            **base_meta,
            "solved": False,
            "attackUsed": None,
            "plaintext": None,
            "recoveredFactors": None,
        }

    attack_name, hit = winner
    factors_out: dict[str, str | None] = {
        "p": str(hit["p"]) if hit.get("p") is not None else None,
        "q": str(hit["q"]) if hit.get("q") is not None else None,
        "d": str(hit["d"]) if hit.get("d") is not None else None,
    }
    return {
        **base_meta,
        "solved": True,
        "attackUsed": attack_name,
        "detail": str(hit.get("detail", "")),
        "plaintext": format_plaintext_payload(int(hit["m"])),
        "recoveredFactors": factors_out if any(factors_out.values()) else None,
    }


def main() -> int:
    """Entry point reading JSON stdin and emitting JSON stdout."""
    try:
        raw_stdin = sys.stdin.read(262_144)
        if not raw_stdin.strip():
            raise ValueError("Empty stdin JSON payload")
        payload = json.loads(raw_stdin)
        if not isinstance(payload, dict):
            raise ValueError("JSON input must be an object")
        result = run_attack(payload)
        sys.stdout.write(json.dumps(result))
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(
            json.dumps({
                "installed": True,
                "usedPycryptodome": HAS_PYCRYPTODOME,
                "solved": False,
                "attackUsed": None,
                "plaintext": None,
                "recoveredFactors": None,
                "attempts": [],
                "durationMs": 0,
                "error": str(exc),
            })
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
