import path from "node:path";
import dns from "node:dns/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { mkdirSync, existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { fetch } from "undici";
import * as cheerio from "cheerio";
import { requireApiKey } from "../auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "uploads");
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".heic",
  ".heif"
]);

function isPrivateIp(address) {
  if (net.isIP(address) === 4) {
    const parts = address.split(".").map((value) => Number(value));
    if (parts.some((part) => Number.isNaN(part))) return true;

    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;

    return false;
  }

  if (net.isIP(address) === 6) {
    const normalized = address.toLowerCase();
    if (normalized === "::1" || normalized === "::") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (normalized.startsWith("fe80")) return true;
  }

  return true;
}

async function validatePreviewUrl(targetUrl) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, error: "invalid_url" };
  }

  if (![/^https?:$/].some((re) => re.test(parsed.protocol))) {
    return { ok: false, error: "invalid_protocol" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "credentials_not_allowed" };
  }

  try {
    const lookups = await dns.lookup(parsed.hostname, { all: true });
    if (!lookups.length) return { ok: false, error: "dns_not_found" };

    for (const entry of lookups) {
      if (isPrivateIp(entry.address)) {
        return { ok: false, error: "private_address_blocked" };
      }
    }
  } catch {
    return { ok: false, error: "dns_failed" };
  }

  return { ok: true };
}

export async function mediaRoutes(fastify) {
  // ensure uploads dir exists
  if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });

  // upload endpoint: accepts JSON { filename, data } where data is base64
  fastify.post(
    "/upload",
    {
      preHandler: requireApiKey,
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
    const body = request.body || {};
    const { filename, data } = body;
    if (!filename || !data) return reply.code(400).send({ error: "missing_fields" });

    const extension = path.extname(String(filename)).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      return reply.code(400).send({ error: "unsupported_file_type" });
    }

    try {
      const safeName = `${Date.now()}-${String(filename).replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const destPath = path.join(uploadsDir, safeName);
      const buf = Buffer.from(String(data), "base64");
      if (buf.length > MAX_UPLOAD_BYTES) {
        return reply.code(413).send({ error: "file_too_large" });
      }
      await writeFile(destPath, buf);
      const url = `/uploads/${safeName}`;
      return { url };
    } catch (err) {
      request.log.error(err);
      return reply.code(500).send({ error: "write_failed" });
    }
    }
  );

  // preview endpoint: fetch URL and extract OG tags
  fastify.get(
    "/preview",
    {
      preHandler: requireApiKey,
      config: {
        rateLimit: {
          max: 60,
          timeWindow: "1 minute"
        }
      }
    },
    async (request, reply) => {
    const { url } = request.query;
    if (!url || typeof url !== "string") return reply.code(400).send({ error: "missing_url" });

    const validation = await validatePreviewUrl(url);
    if (!validation.ok) {
      return reply.code(400).send({ error: validation.error });
    }

    try {
      const res = await fetch(url, { timeout: 5000 });
      const html = await res.text();
      const $ = cheerio.load(html);

      const ogTitle = $('meta[property="og:title"]').attr('content') || $('meta[name="twitter:title"]').attr('content') || $('title').text() || null;
      const ogDesc = $('meta[property="og:description"]').attr('content') || $('meta[name="description"]').attr('content') || $('meta[name="twitter:description"]').attr('content') || null;
      const ogImage = $('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content') || null;

      return { url, title: ogTitle, description: ogDesc, image: ogImage };
    } catch (err) {
      request.log.warn({ err }, "preview_fetch_failed");
      return reply.code(500).send({ error: "fetch_failed" });
    }
    }
  );
}
