import { z } from "zod";
import { decimal, hex32 } from "./common.js";

/** GET /v1/blocks/{height}/qubo (served to the browser through this explorer's proxy). */
export const quboMeta = z
  .looseObject({
    block_number: z.int().nonnegative(),
    execution_block_hash: hex32,
    beacon_slot: z.int().nonnegative(),
    beacon_block_root: hex32,
    parent_block_root: hex32,
    instance_hash: hex32,
    /** Signed decimal; magnitude exceeds 2^64, so it is parsed as bigint. */
    objective_value: decimal,
    problem_size: z.int().positive(),
    solution_length: z.int().positive(),
    solution: z.string().regex(/^[01]+$/, "solution must contain only 0 and 1"),
  })
  .refine((m) => m.solution.length === m.solution_length, { message: "solution length differs from solution_length", path: ["solution"] });
export type RawQuboMeta = z.infer<typeof quboMeta>;

export const quboErrorBody = z.looseObject({ error: z.string() });
