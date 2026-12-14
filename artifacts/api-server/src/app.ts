import "./env.js";
import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { createCorsOptions, createRateLimit } from "./lib/security";

const app: Express = express();
const loggedRoutes = new Set([
  "/api/healthz", "/api/readyz", "/api/sigil/analyze", "/api/sigil/analyze-stream",
  "/api/sigil/approvals/health", "/api/sigil/contract-diff", "/api/sigil/hall-of-shame",
  "/api/sigil/history", "/api/sigil/maintenance/retention", "/api/sigil/monitor/v2/solana/scan",
  "/api/sigil/simulate", "/api/sigil/simulate-v2",
]);

function requestLogRoute(url: string | undefined) {
  const path = url?.split("?", 1)[0]?.toLowerCase().replace(/\/$/, "") ?? "";
  if (loggedRoutes.has(path)) return path;
  if (path.startsWith("/api/sigil/history/")) return "/api/sigil/history/:id";
  return "/unmatched";
}

app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: requestLogRoute(req.url),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(helmet());
app.use(cors(createCorsOptions()));
app.use(createRateLimit());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// Express includes malformed parameters in URIError messages. Do not send or log them.
app.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (error instanceof URIError && requestLogRoute(req.originalUrl) === "/api/sigil/history/:id" && !res.headersSent) {
    res.status(400).json({ error: "invalid_history_path" });
    return;
  }
  next(error);
});

export default app;
