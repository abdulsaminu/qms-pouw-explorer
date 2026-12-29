import { describe, expect, it } from "vitest";
import { PALETTE_PAGES, parseSearch } from "@/lib/search";

describe("search resolves by pattern", () => {
  it("integer → block, with the QUBO page as a secondary result", () => {
    const r = parseSearch("179949");
    expect(r[0]).toMatchObject({ kind: "block", height: 179949, href: "/block/179949" });
    expect(r[1]).toMatchObject({ kind: "qubo", href: "/qubo/179949" });
    expect(parseSearch("179,949")[0]).toMatchObject({ kind: "block", height: 179949 });
  });
  it("q123 and 'qubo 123' → QUBO problem", () => {
    expect(parseSearch("q123")[0]).toMatchObject({ kind: "qubo", height: 123, href: "/qubo/123" });
    expect(parseSearch("QUBO 123")[0]).toMatchObject({ kind: "qubo", height: 123 });
  });
  it("66-character hex needs a lookup (block or transaction)", () => {
    const h = "0x" + "ab".repeat(32);
    expect(parseSearch(h)).toEqual([{ kind: "hash", hash: h, label: expect.any(String) }]);
  });
  it("42-character address → external", () => {
    const a = "0x" + "01".repeat(20);
    expect(parseSearch(a)[0]).toMatchObject({ kind: "address", external: true, href: `https://testnet.qmsscan.io/address/${a}` });
  });
  it("Rewards and Finality are listed as pages", () => {
    for (const href of ["/network/rewards", "/network/finality"]) expect(PALETTE_PAGES).toContainEqual(expect.objectContaining({ href, available: true }));
  });
  it("anything else: no guessing", () => {
    expect(parseSearch("hello")[0]!.kind).toBe("none");
    expect(parseSearch("0x123")[0]!.kind).toBe("none");
    expect(parseSearch("   ")).toEqual([]);
    expect(parseSearch("99999999999999")[0]!.kind).toBe("none");
  });
});
