#!/usr/bin/env node
import { main } from "./main.ts";
import { processIo } from "./io.ts";

// `scrapeloom ... | head` closes the pipe early: stop quietly, as other tools do.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2), processIo());
