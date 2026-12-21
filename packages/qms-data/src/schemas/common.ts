import { z } from "zod";
import { QmsDataError, type DataSource, type DriftHandler } from "../errors.js";

export const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 32-byte hex hash");
export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 20-byte hex address");
/** JSON-RPC quantity: 0x-prefixed hex without leading zeros (we accept any 0x hex). */
export const quantity = z.string().regex(/^0x[0-9a-fA-F]+$/, "expected a hex quantity");
export const hexData = z.string().regex(/^0x[0-9a-fA-F]*$/, "expected hex data");
/** Blockscout amounts and counters: base-10 integer strings (may exceed 2^64). */
/**
 * Fields seen in Phase 1 responses that the explorer does not use. Declaring
 * them keeps drift reports to genuinely new fields.
 */
export const observed = (...keys: string[]): Record<string, z.ZodOptional<z.ZodUnknown>> =>
  Object.fromEntries(keys.map((k) => [k, z.unknown().optional()]));

export const decimal = z.string().regex(/^-?\d+$/, "expected a decimal integer string");

/**
 * Validates a response. Shape errors throw QmsDataError("schema"); unknown
 * keys in the given objects are reported through `onDrift` and kept.
 */
export function validate<S extends z.ZodType>(
  schema: S,
  data: unknown,
  ctx: { source: DataSource; endpoint: string; onDrift?: DriftHandler | undefined },
): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues.slice(0, 20).map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
    throw new QmsDataError(
      "schema",
      ctx.source,
      ctx.endpoint,
      `Response from ${ctx.endpoint} did not match the expected shape: ${issues.map((i) => `${i.path || "(root)"} ${i.message}`).join("; ")}`,
      { issues },
    );
  }
  if (ctx.onDrift) {
    const unknownKeys = findUnknownKeys(schema, data, "");
    if (unknownKeys.length) ctx.onDrift({ source: ctx.source, endpoint: ctx.endpoint, unknownKeys });
  }
  return r.data;
}

/** Walks objects and arrays declared in the schema and lists keys the schema does not declare. */
function findUnknownKeys(schema: z.ZodType, data: unknown, path: string, out: Set<string> = new Set()): string[] {
  const s = unwrap(schema);
  if (s instanceof z.ZodObject && data && typeof data === "object" && !Array.isArray(data)) {
    const shape = s.shape as Record<string, z.ZodType>;
    for (const k of Object.keys(data)) {
      const child = shape[k];
      if (!child) out.add(path ? `${path}.${k}` : k);
      else findUnknownKeys(child, (data as Record<string, unknown>)[k], path ? `${path}.${k}` : k, out);
    }
  } else if (s instanceof z.ZodArray && Array.isArray(data)) {
    for (const item of data) findUnknownKeys(s.element as z.ZodType, item, `${path}[]`, out);
  }
  return [...out];
}

function unwrap(s: z.ZodType): z.ZodType {
  let cur: z.ZodType = s;
  for (let i = 0; i < 8; i++) {
    if (cur instanceof z.ZodOptional || cur instanceof z.ZodNullable || cur instanceof z.ZodDefault) cur = cur.unwrap() as z.ZodType;
    else if (cur instanceof z.ZodPipe) cur = cur.in as z.ZodType;
    else break;
  }
  return cur;
}
