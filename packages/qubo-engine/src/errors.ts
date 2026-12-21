/** Why a QUBO instance or solution was rejected. Each code maps to one user-facing reason. */
export type QuboErrorCode =
  | "empty_input"
  | "gzip_error"
  | "bad_banner"
  | "unsupported_format"
  | "bad_size"
  | "not_square"
  | "too_large"
  | "bad_value"
  | "unsupported_coefficient_range"
  | "too_few_values"
  | "too_many_values"
  | "bad_solution"
  | "size_mismatch"
  | "aborted";

export class QuboError extends Error {
  override readonly name = "QuboError";
  constructor(
    readonly code: QuboErrorCode,
    message: string,
    /** Extra context: value index, line number, expected and actual counts. */
    readonly detail: Readonly<Record<string, number | string>> = {},
  ) {
    super(message);
  }
}

export const isQuboError = (e: unknown): e is QuboError => e instanceof QuboError;
