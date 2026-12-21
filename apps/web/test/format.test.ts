import { describe, expect, it } from "vitest";
import { MINUS, amountTitle, formatAmount, formatDuration, formatHeight, formatInteger, formatObjectiveFull, formatObjectiveShort, relativeTime, shortHash, utc } from "@/lib/format";

describe("Phase 3 formats", () => {
  it("heights use comma groups", () => {
    expect(formatHeight(179949)).toBe("179,949");
    expect(formatHeight(0)).toBe("0");
    expect(formatHeight(1234567n)).toBe("1,234,567");
  });

  it("amounts: 6 decimals, truncated, trimmed to at least 2", () => {
    expect(formatAmount(37112223567499953695n)).toBe("37.112223"); // truncates, never rounds up
    expect(formatAmount(34637296000000000000n)).toBe("34.637296");
    expect(formatAmount(12370460000000000000n)).toBe("12.37046");
    expect(formatAmount(10n ** 18n)).toBe("1.00");
    expect(formatAmount(0n)).toBe("0.00");
    expect(formatAmount(1234567n * 10n ** 18n)).toBe("1,234,567.00");
    expect(formatAmount(5n * 10n ** 17n)).toBe("0.50");
  });

  it("amounts below 0.000001 QMS read '< 0.000001'", () => {
    expect(formatAmount(1n)).toBe("< 0.000001");
    expect(formatAmount(10n ** 12n - 1n)).toBe("< 0.000001");
    expect(formatAmount(10n ** 12n)).toBe("0.000001");
  });

  it("negative amounts use a true minus sign", () => {
    expect(formatAmount(-(10n ** 18n))).toBe(`${MINUS}1.00`);
  });

  it("amount hover shows exact attoQMS", () => {
    expect(amountTitle(37112223567499953695n)).toBe("37,112,223,567,499,953,695 attoQMS (37.112223567499953695 QMS)");
  });

  it("objective short form: 3 significant figures, no Number conversion", () => {
    expect(formatObjectiveShort(-43887380526172163756n)).toBe(`${MINUS}4.38 × 10¹⁹`);
    expect(formatObjectiveShort(-46055456035501190195n)).toBe(`${MINUS}4.60 × 10¹⁹`);
    expect(formatObjectiveShort(123456n)).toBe("1.23 × 10⁵");
    expect(formatObjectiveShort(-999n)).toBe(`${MINUS}999`);
    expect(formatObjectiveShort(0n)).toBe("0");
    // beyond 2^64 and far beyond Number precision
    expect(formatObjectiveShort(-(10n ** 40n) - 7n)).toBe(`${MINUS}1.00 × 10⁴⁰`);
  });

  it("objective full form: comma groups", () => {
    expect(formatObjectiveFull(-43887380526172163756n)).toBe(`${MINUS}43,887,380,526,172,163,756`);
    expect(formatInteger(7385n)).toBe("7,385");
  });

  it("hashes: 6 + 4 hex characters", () => {
    expect(shortHash("0x4f4b18aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4cb9")).toBe("0x4f4b18…4cb9");
    expect(shortHash("0x0000000000000000000000000000000000000101")).toBe("0x000000…0101");
    expect(shortHash("0x1234")).toBe("0x1234");
  });

  it("relative time and UTC", () => {
    const t = 1_800_000_000;
    expect(relativeTime(t, t * 1000)).toBe("now");
    expect(relativeTime(t, (t + 12) * 1000)).toBe("12 s ago");
    expect(relativeTime(t, (t + 240) * 1000)).toBe("4 min ago");
    expect(relativeTime(t, (t + 3 * 3600) * 1000)).toBe("3 h ago");
    expect(relativeTime(t + 5, t * 1000)).toBe("now"); // clock skew never shows the future
    expect(utc(0)).toBe("1970-01-01 00:00:00 UTC");
  });

  it("durations: one decimal under 10 s", () => {
    expect(formatDuration(9730)).toBe("9.7 s");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(72_000)).toBe("1 min 12 s");
  });
});
