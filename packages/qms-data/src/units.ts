/** 1 QMS = 10^18 attoQMS (the chain's base unit, like wei). */
export const ATTO_PER_QMS = 10n ** 18n;
/** Withdrawal amounts in execution headers are in gwei (10^9 attoQMS). */
export const ATTO_PER_GWEI = 10n ** 9n;

export const hexToBigInt = (h: string): bigint => BigInt(h);

export function hexToNumber(h: string): number {
  const v = BigInt(h);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${h} exceeds the safe integer range`);
  return Number(v);
}

export const gweiToAtto = (gwei: bigint): bigint => gwei * ATTO_PER_GWEI;

/**
 * Formats attoQMS as QMS with a fixed number of decimals, truncating (never
 * rounding up) so a displayed amount is never larger than the real one.
 * formatQms(37112223567499953695n, 6) === "37.112223"
 */
export function formatQms(atto: bigint, decimals = 6, opts: { group?: boolean } = {}): string {
  if (decimals < 0 || decimals > 18 || !Number.isInteger(decimals)) throw new RangeError("decimals must be an integer from 0 to 18");
  const neg = atto < 0n;
  const abs = neg ? -atto : atto;
  const whole = abs / ATTO_PER_QMS;
  const frac = abs % ATTO_PER_QMS;
  let w = whole.toString();
  if (opts.group) w = w.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const f = decimals ? "." + frac.toString().padStart(18, "0").slice(0, decimals) : "";
  return (neg ? "-" : "") + w + f;
}

/** Exact decimal string of an attoQMS amount in QMS (all 18 decimals, trailing zeros trimmed). */
export function attoToQmsExact(atto: bigint): string {
  const s = formatQms(atto, 18);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
