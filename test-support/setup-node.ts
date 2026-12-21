import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { join } from "node:path";

const g = globalThis as Record<string, unknown>;
g.TEST_RUNTIME = "node";
g.loadFixtureBytes = async (rel: string) => new Uint8Array(await readFile(join(__REPO_ROOT__, rel)));
g.openFixtureStream = async (rel: string) =>
  Readable.toWeb(createReadStream(join(__REPO_ROOT__, rel), { highWaterMark: 64 * 1024 })) as ReadableStream<Uint8Array>;
