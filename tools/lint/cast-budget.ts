// The unsafe `as` casts (typescript/no-unsafe-type-assertion) each file may
// still have. ethmetal started with none, so every file's budget is zero: a
// file that isn't listed may have none.
//
// tools/lint/oxlint.ts fails when a file has more casts than its number here,
// and, on a full run, when it has fewer, until the number comes down. So the
// numbers only go down. Never add a file: parse the value with a zod schema,
// or narrow it with a type guard. Adding one needs the operator's approval.
export const CAST_BUDGET: Readonly<Record<string, number>> = {}
