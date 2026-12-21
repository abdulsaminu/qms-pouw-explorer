declare const __REPO_ROOT__: string;
/** Reads a repository file as bytes (Node: fs; browser: Vite dev server). Path is relative to the repo root. */
declare function loadFixtureBytes(relPath: string): Promise<Uint8Array>;
/** Same file as a stream, the way an instance arrives over the network. */
declare function openFixtureStream(relPath: string): Promise<ReadableStream<Uint8Array>>;
declare const TEST_RUNTIME: "node" | "browser";
