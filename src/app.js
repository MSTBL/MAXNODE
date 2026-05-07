import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodesRoutes } from "./routes/nodes.js";
import { mediaRoutes } from "./routes/media.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.join(__dirname, "..", "dist");

export function buildApp() {
  const app = Fastify({
    logger: true,
    bodyLimit: 8 * 1024 * 1024
  });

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

  // serve uploaded files (ensure uploads directory exists)
  const uploadsRoot = path.join(__dirname, "..", "uploads");
  if (!existsSync(uploadsRoot)) {
    mkdirSync(uploadsRoot, { recursive: true });
  }
  app.register(fastifyStatic, {
    root: uploadsRoot,
    prefix: "/uploads/",
    decorateReply: false
  });

  // register media routes
  app.register(mediaRoutes);

  app.register(rateLimit, {
    global: false,
    keyGenerator: (request) => request.ip
  });

  app.get("/health", async () => ({ ok: true }));
  app.register(nodesRoutes);

  return app;
}
