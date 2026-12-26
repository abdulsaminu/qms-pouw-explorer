export interface AssertionResult {
  group: "multitab" | "check8";
  name: string;
  pass: boolean;
}
export const BROWSER_FORMAT: string;
export function isQmsHost(host: string, synthetic: boolean): boolean;
export function isQmsUrl(url: string, synthetic: boolean): boolean;
export const EXPECTED_ASSERTIONS: { multitab: string[]; multitabLiveOnly: string[]; check8: string[] };
export function expectedAssertions(synthetic: boolean): { group: "multitab" | "check8"; name: string }[];
export function browserDoneProblems(done: unknown, format: string, recorded: readonly unknown[], synthetic: boolean): string[];
