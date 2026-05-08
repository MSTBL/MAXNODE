import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import fastifyCookie from "@fastify/cookie";
import fastifyHelmet from "@fastify/helmet";
import fastifyCors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodesRoutes } from "./routes/nodes.js";
import { mediaRoutes, MAX_UPLOAD_BYTES } from "./routes/media.js";
import { authRoutes } from "./routes/auth.js";
import { attachSession } from "./middleware/session.js";
import { enforceJsonMutation } from "./middleware/csrf.js";
import { cleanupExpiredSessions } from "./auth/sessions.js";
import { pool } from "./db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.join(__dirname, "..", "dist");

const UPLOAD_STATIC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
};

const READY_TIMEOUT_MS = 1000;

export function buildApp() {
  // Fail fast: COOKIE_SECRET must be set in production. In dev/test we
  // still warn but fall back to an obvious placeholder so local startup
  // doesn't crash before the developer notices the .env miss.
  let cookieSecret = process.env.COOKIE_SECRET;
  if (!cookieSecret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "COOKIE_SECRET is required in production. Generate one with " +
        "`node -e \"console.log(require('crypto').randomBytes(64).toString('hex'))\"`"
      );
    }
    cookieSecret = "dev-only-cookie-secret-do-not-use-in-prod-please-set-COOKIE_SECRET";
  }

  // Honor X-Forwarded-For/Proto only when explicitly opted in. Without this,
  // request.ip behind a reverse proxy is the proxy's IP, which collapses
  // per-IP rate limits to a single key.
  const trustProxy = process.env.TRUST_PROXY === "1";

  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || "info"
    },
    bodyLimit: 8 * 1024 * 1024,
    trustProxy
  });

  // Baseline HTTP security headers. HSTS is enabled only in production so
  // local http://127.0.0.1 dev stays usable. Frame-ancestors is hardened to
  // 'none' (helmet's default is SAMEORIGIN, which is too permissive given we
  // don't render this app in any frame).
  app.register(fastifyHelmet, {
    global: true,
    frameguard: { action: "deny" },
    crossOriginResourcePolicy: { policy: "same-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
    hsts: process.env.NODE_ENV === "production"
      ? { maxAge: 15_552_000, includeSubDomains: true }
      : false
  });

  // Same-origin only. No allow-listed cross-origin clients today; future
  // additions should make the allow-list explicit and env-driven.
  app.register(fastifyCors, {
    origin: false,
    credentials: true
  });

  // Cookie plugin must be registered before any route or hook that reads
  // request.cookies / request.unsignCookie.
  app.register(fastifyCookie, {
    secret: cookieSecret
  });

  // CSRF defense-in-depth: enforce JSON Content-Type and same-site origin
  // on every mutating request BEFORE attachSession (cheaper to reject early
  // and avoids a needless session lookup on rejected requests).
  //
  // Registered as `onRequest` so it runs BEFORE Fastify's body parser. This
  // matters: on an unknown Content-Type Fastify itself would return its
  // default 415 with `{statusCode, code, error, message}` body, which would
  // mask our spec-mandated `{"error": "unsupported_media_type"}` response.
  app.addHook("onRequest", enforceJsonMutation);

  // Global session loader — runs on every request so route handlers can
  // read `request.user`. Routes that *require* auth use `requireSession`.
  app.addHook("preHandler", attachSession);

  if (existsSync(distRoot)) {
    app.register(fastifyStatic, {
      root: distRoot,
      prefix: "/"
    });
  } else if (process.env.VITE_DEV_SERVER_URL) {
    app.get("/", async (request, reply) => {
      return reply.redirect(process.env.VITE_DEV_SERVER_URL);
    });
  }

  // serve uploaded files (ensure uploads directory exists) with hardened headers
  const uploadsRoot = path.join(__dirname, "..", "uploads");
  if (!existsSync(uploadsRoot)) {
    mkdirSync(uploadsRoot, { recursive: true });
  }
  app.register(fastifyStatic, {
    root: uploadsRoot,
    prefix: "/uploads/",
    decorateReply: false,
    setHeaders(reply) {
      for (const [name, value] of Object.entries(UPLOAD_STATIC_HEADERS)) {
        // @fastify/static passes a node res; both setHeader and Fastify reply work
        if (typeof reply.setHeader === "function") {
          reply.setHeader(name, value);
        } else if (typeof reply.header === "function") {
          reply.header(name, value);
        }
      }
    }
  });

  // multipart for /upload — single file, hard size cap, no extra fields allowed
  app.register(fastifyMultipart, {
    limits: {
      fileSize: MAX_UPLOAD_BYTES,
      files: 1,
      fields: 0,
      fieldSize: 1024
    }
  });

  // register media routes (depends on multipart being registered first)
  app.register(mediaRoutes);

  if (process.env.NODE_ENV !== "test" && process.env.DISABLE_RATE_LIMIT !== "1") {
    app.register(rateLimit, {
      global: false,
      keyGenerator: (request) => request.ip
    });
  }

  // Liveness probe: process is up. Does NOT touch the DB.
  app.get("/health", async () => ({ ok: true }));

  // Readiness probe: only OK when the DB pool answers `SELECT 1` within
  // READY_TIMEOUT_MS. K8s/PM2 readiness probes should hit /ready, not /health.
  app.get("/ready", async (request, reply) => {
    try {
      await Promise.race([
        pool.query("SELECT 1"),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("ready_timeout")), READY_TIMEOUT_MS)
        )
      ]);
      return { ok: true };
    } catch (err) {
      request.log.warn({ err }, "ready check failed");
      return reply.code(503).send({ ok: false });
    }
  });

  app.register(authRoutes);
  app.register(nodesRoutes);

  // Best-effort startup cleanup of expired session rows. Runs once and
  // logs but never blocks startup on failure.
  app.ready().then(() => {
    cleanupExpiredSessions().catch((err) => {
      app.log.warn({ err }, "cleanupExpiredSessions failed at startup");
    });
  });

  return app;
}
