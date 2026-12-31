/** What the output of a check says. `none` = it ran and found no tests; null = it does not say. */
export type SaidResult = "passed" | "failed" | "none" | null;

const BAD = [/\b[1-9]\d* (?:tests? |suites? |specs? )?(?:failed|failing|failures?|errors?)\b/i, /^\W*fail:? [1-9]/im, /\bFAILED\b/, /^\s*FAIL\b/m, /\berror TS\d+/, /\bnpm ERR!|ELIFECYCLE/];
const GOOD = [/\b[1-9]\d* (?:tests? )?(?:passed|passing)\b/i, /^\W*pass:? [1-9]/im, /^OK\b/m, /test result: ok/, /^ok\s+\S+\s+[\d(]/m, /All checks passed/i, /no issues found/i, /\bfound 0 errors/i];
const EMPTY = [/\bno tests? (?:found|ran|to run|files? found)/i, /\bcollected 0 items/i, /^\W*tests:? 0\b/im];

export const readResult = (output: string): SaidResult => (BAD.some((r) => r.test(output)) ? "failed" : EMPTY.some((r) => r.test(output)) && !GOOD.some((r) => r.test(output)) ? "none" : GOOD.some((r) => r.test(output)) ? "passed" : null);
