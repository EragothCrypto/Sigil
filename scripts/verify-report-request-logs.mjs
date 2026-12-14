import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const reportId = "5a111111-2222-4333-8444-555555555555";
const queryOnly = "only-in-test-query";
const unknownPath = "only-in-test-unknown-path";
const expectedRoutes = [
  "/api/sigil/history/:id", "/api/sigil/history", "/api/sigil/history/:id",
  "/api/sigil/history/:id", "/api/sigil/history/:id", "/api/sigil/history/:id", "/unmatched",
  "/api/healthz", "/api/sigil/history/:id", "/api/sigil/history/:id",
];

if (process.argv[2] !== "--child") {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child"], {
    encoding: "utf8", timeout: 25_000, windowsHide: true,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.ok(!child.stdout.includes(reportId), "the report ID must never appear in request stdout");
  assert.ok(!child.stderr.includes(reportId), "the report ID must never appear in request stderr");
  assert.ok(!child.stdout.includes(queryOnly), "query values must never appear in request stdout");
  assert.ok(!child.stdout.includes(unknownPath), "unknown path input must never appear in request stdout");
  const routes = child.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
    .filter(row => row.req?.method === "GET" && row.res).map(row => row.req.url);
  assert.deepEqual(routes, expectedRoutes);
  console.log("Built request logs: path and query forms, encoded and case aliases, both history wrappers, unknown path and health control passed.");
} else {
  Object.assign(process.env, {
    NODE_ENV: "production", LOG_LEVEL: "info",
    DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
    AI_INTEGRATIONS_OPENAI_API_KEY: "test-placeholder",
    AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:1",
  });
  const { default: app } = await import("../artifacts/api-server/dist/app.mjs");
  async function check(handler, paths) {
    const server = createServer(handler).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      for (const [path, status] of paths) {
        const reply = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { signal: AbortSignal.timeout(4000) });
        assert.equal(reply.status, status);
        await reply.text();
      }
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  await check(app, [
    [`/api/sigil/history/${reportId}`, 500],
    [`/api/sigil/history?id=${reportId}&extra=${queryOnly}`, 500],
    [`/API/Sigil/History/%35${reportId.slice(1)}/`, 500],
    [`/api/sigil/history/${encodeURIComponent("nested/" + reportId)}`, 500],
    [`/api/sigil/history/${reportId}/extra`, 404],
    [`/api/sigil/history/${reportId}%E0%A4%A`, 400],
    [`/api/${unknownPath}`, 404],
    ["/api/healthz", 200],
  ]);
  for (const file of ["../api/sigil/history/[id].js", "../artifacts/sigil/api/sigil/history/[id].js"]) {
    const { default: history } = await import(file);
    await check((req, res) => {
      req.query = {id: new URL(req.url, "http://localhost").searchParams.get("id")};
      return history(req, res);
    }, [
      [`/api/sigil/history?id=${reportId}`, 500],
      [`/api/sigil/history/${reportId}%E0%A4%A`, 400],
    ]);
  }
  process.exit(0);
}
