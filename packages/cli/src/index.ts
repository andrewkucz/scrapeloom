/**
 * @scrapeloom/cli: the `scrapeloom` command. `main()` runs it in-process
 * (embedding, tests) with any {@link Io}.
 *
 * @packageDocumentation
 */
export { COMMAND_GROUPS, main, VERSION } from "./main.ts";
export { processIo, type Io } from "./io.ts";
export { EXIT } from "./errors.ts";
