/**
 * Everything the CLI touches outside itself, injectable so commands can be
 * run in-process (tests, embedding) without a terminal or the network.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { FetchLike } from "@scrapeloom/core";

export interface Io {
  /** Writes to standard output. */
  stdout(text: string): void;
  /** Writes to standard error. */
  stderr(text: string): void;
  /** Reads all of standard input. */
  readStdin(): Promise<string>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  /** Directory relative paths resolve against. */
  cwd: string;
  /** Network access. Default `globalThis.fetch`. */
  fetch: FetchLike;
  /** Whether stdout and stderr are terminals (colors, progress). */
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
  env: Record<string, string | undefined>;
}

/** The real process: stdio, the file system, and `globalThis.fetch`. */
export function processIo(): Io {
  return {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
    readFile: (path) => readFile(resolve(process.cwd(), path), "utf8"),
    writeFile: async (path, content) => {
      const target = resolve(process.cwd(), path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    cwd: process.cwd(),
    fetch: (input, init) => globalThis.fetch(input, init),
    stdoutIsTTY: process.stdout.isTTY === true,
    stderrIsTTY: process.stderr.isTTY === true,
    env: process.env,
  };
}
