const g = globalThis as Record<string, unknown>;
g.TEST_RUNTIME = "browser";
const url = (rel: string) => `/__fixtures__/${rel}`;
async function get(rel: string): Promise<Response> {
  const r = await fetch(url(rel));
  if (!r.ok) throw new Error(`fixture ${rel}: HTTP ${r.status}`);
  return r;
}
g.loadFixtureBytes = async (rel: string) => new Uint8Array(await (await get(rel)).arrayBuffer());
g.openFixtureStream = async (rel: string) => (await get(rel)).body as ReadableStream<Uint8Array>;
