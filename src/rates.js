/**
 * Counter math for SNMP interface statistics.
 *
 * SNMP octet counters are unsigned integers that wrap around. 64-bit HC
 * counters practically never wrap, but plenty of access switches still only
 * expose the 32-bit `ifInOctets` / `ifOutOctets`, which wrap every ~34 seconds
 * on a 1 Gbps port. This module keeps that logic in one place and testable.
 */

export const COUNTER_32_MAX = 2 ** 32;

/**
 * Difference between two counter readings.
 *
 * Returns `null` when the counter went backwards in a way that cannot be a
 * 32-bit wrap (device reboot, interface reset, counter cleared). Callers treat
 * that as "no rate this tick" instead of reporting a huge negative spike.
 *
 * @param {number|null|undefined} prev
 * @param {number|null|undefined} cur
 * @param {32|64} bits
 * @returns {number|null}
 */
export function counterDelta(prev, cur, bits = 64) {
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return null;
  if (prev < 0 || cur < 0) return null;
  if (cur >= prev) return cur - prev;
  if (bits === 32 && prev - cur > 2 ** 31) {
    return COUNTER_32_MAX - prev + cur;
  }
  return null;
}

/**
 * Bits per second between two counter readings.
 *
 * @param {number|null|undefined} prev
 * @param {number|null|undefined} cur
 * @param {number} elapsedMs
 * @param {32|64} bits
 * @returns {number|null} rounded bits per second, or null when unknown
 */
export function computeRate(prev, cur, elapsedMs, bits = 64) {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const delta = counterDelta(prev, cur, bits);
  if (delta === null) return null;
  return Math.round((delta * 8 * 1000) / elapsedMs);
}

/**
 * Percent of interface speed used by the given bits per second.
 *
 * @param {number|null} bps
 * @param {number|null} speedBps
 * @returns {number|null}
 */
export function utilization(bps, speedBps) {
  if (!Number.isFinite(bps) || !Number.isFinite(speedBps) || speedBps <= 0) return null;
  return Math.min(100, (bps / speedBps) * 100);
}
