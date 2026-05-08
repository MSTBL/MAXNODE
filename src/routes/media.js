import path from "node:path";
import dns from "node:dns/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { mkdirSync, existsSync } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { Agent, fetch } from "undici";
import * as cheerio from "cheerio";
import { fileTypeFromBuffer } from "file-type";
import { requireSession } from "../middleware/session.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "..", "uploads");

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const PREVIEW_TIMEOUT_MS = 5000;
const PREVIEW_MAX_BYTES = 1 * 1024 * 1024;
const MAGIC_SAMPLE_BYTES = 4100;

const ALLOWED_MIME_TO_EXT = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/heic", "heic"],
  ["image/heif", "heif"]
]);

// ---------------------------------------------------------------------------
// SSRF helpers
// ---------------------------------------------------------------------------

/**
 * Returns true if `address` is a valid IP that falls inside any reserved /
 * loopback / private / link-local / IPv4-mapped IPv6 range. Returns true for
 * invalid input (fail-closed). Returns false only for valid public addresses.
 */
export function isReservedAddress(address) {
  const v = net.isIP(address);
  if (v === 0) return true;

  if (v === 4) {
    const parts = address.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10/8
    if (a === 127) return true; // 127/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    if (a === 169 && b === 254) return true; // 169.254/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 benchmark
    if (a >= 224 && a <= 239) return true; // 224/4 multicast
    if (a >= 240) return true; // 240/4 reserved (incl. 255.255.255.255)
    return false;
  }

  // IPv6
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  // unique-local fc00::/7  → first byte 0xFC or 0xFD (string prefix fc/fd)
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  // link-local fe80::/10
  if (
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  ) {
    return true;
  }
  // IPv4-mapped IPv6 ::ffff:0:0/96 — recursively check the embedded v4
  if (lower.startsWith("::ffff:")) {
    const tail = lower.slice("::ffff:".length);
    // tail may already be in dotted form (e.g. ::ffff:127.0.0.1)
    if (tail.includes(".")) return isReservedAddress(tail);
    // or hex form like ::ffff:7f00:1 — convert two hextets to dotted v4
    const hextets = tail.split(":");
    if (hextets.length === 2) {
      const high = parseInt(hextets[0], 16);
      const low = parseInt(hextets[1], 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        const v4 = `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
        return isReservedAddress(v4);
      }
    }
    return true;
  }
  // 4to6 translation 64:ff9b::/96
  if (lower.startsWith("64:ff9b:")) return true;

  return false;
}

async function validatePreviewUrl(targetUrl) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, error: "invalid_url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "invalid_protocol" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "credentials_not_allowed" };
  }

  // If the hostname is itself an IP literal, validate it directly and pin it.
  if (net.isIP(parsed.hostname)) {
    if (isReservedAddress(parsed.hostname)) {
      return { ok: false, error: "private_address_blocked" };
    }
    return { ok: true, parsed, pinnedIp: parsed.hostname };
  }

  let lookups;
  try {
    lookups = await dns.lookup(parsed.hostname, { all: true });
  } catch {
    return { ok: false, error: "dns_failed" };
  }

  if (!lookups || lookups.length === 0) {
    return { ok: false, error: "dns_not_found" };
  }

  // Reject if ANY resolved address is reserved (don't allow attacker to mix
  // public + private records to win the race).
  for (const entry of lookups) {
    if (isReservedAddress(entry.address)) {
      return { ok: false, error: "private_address_blocked" };
    }
  }

  // Pin the first resolved address — undici will connect to this IP, not
  // re-resolve, eliminating the DNS-rebinding window.
  return { ok: true, parsed, pinnedIp: lookups[0].address };
}

/**
 * Build a one-shot undici Agent that connects to a fixed IP regardless of
 * what the URL hostname resolves to. Keeps SNI/Host correct for TLS/HTTP.
 */
function buildPinnedAgent(pinnedIp) {
  return new Agent({
    connect: {
      lookup: (_hostname, _options, cb) => {
        const family = net.isIP(pinnedIp);
        cb(null, pinnedIp, family === 6 ? 6 : 4);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function mediaRoutes(fastify) {
  if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });

  // ---- POST /upload -------------------------------------------------------
  fastify.post(
    "/upload",
    {
      preHandler: requireSession,
      config: {
        // CSRF guard: this route accepts multipart bodies (not JSON).
        csrfContentType: "multipart",
        rateLimit: { max: 20, timeWindow: "1 minute" }
      }
    },
    async (request, reply) => {
      // Reject non-multipart content types early (legacy JSON base64 clients).
      if (!request.isMultipart || !request.isMultipart()) {
        return reply.code(415).send({ error: "expected_multipart" });
      }

      let part;
      try {
        part = await request.file();
      } catch (err) {
        request.log.warn({ err }, "upload_multipart_parse_failed");
        return reply.code(400).send({ error: "invalid_multipart" });
      }

      if (!part) {
        return reply.code(400).send({ error: "missing_file" });
      }

      const originalName = String(part.filename || "upload");
      const sanitized = originalName.replace(/[^a-zA-Z0-9._-]/g, "_") || "upload";
      const baseStem = sanitized.replace(/\.[^.]+$/, "") || "upload";
      const tempPath = path.join(
        uploadsDir,
        `.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      );

      // Stream to temp file while collecting the first MAGIC_SAMPLE_BYTES
      // for magic-byte detection. Bail out on the multipart `truncated` flag.
      const sampleChunks = [];
      let sampled = 0;

      const tap = new Transform({
        transform(chunk, _enc, cb) {
          if (sampled < MAGIC_SAMPLE_BYTES) {
            const need = MAGIC_SAMPLE_BYTES - sampled;
            const slice = chunk.length > need ? chunk.subarray(0, need) : chunk;
            sampleChunks.push(Buffer.from(slice));
            sampled += slice.length;
          }
          cb(null, chunk);
        }
      });

      try {
        await pipeline(part.file, tap, createWriteStream(tempPath));
      } catch (err) {
        await safeUnlink(tempPath);
        // @fastify/multipart throws when fileSize limit is exceeded
        if (err && (err.code === "FST_REQ_FILE_TOO_LARGE" || err.message?.includes("Reach"))) {
          return reply.code(413).send({ error: "file_too_large" });
        }
        request.log.error({ err }, "upload_stream_failed");
        return reply.code(500).send({ error: "write_failed" });
      }

      if (part.file.truncated) {
        await safeUnlink(tempPath);
        return reply.code(413).send({ error: "file_too_large" });
      }

      const sample = Buffer.concat(sampleChunks);
      const detected = await fileTypeFromBuffer(sample);
      const ext = detected ? ALLOWED_MIME_TO_EXT.get(detected.mime) : undefined;

      if (!ext) {
        await safeUnlink(tempPath);
        return reply.code(415).send({ error: "unsupported_file_type" });
      }

      // Rename temp file to its final, safe, deterministic name
      const finalName = `${Date.now()}-${baseStem}.${ext}`;
      const finalPath = path.join(uploadsDir, finalName);
      try {
        await rename(tempPath, finalPath);
      } catch (err) {
        await safeUnlink(tempPath);
        request.log.error({ err }, "upload_rename_failed");
        return reply.code(500).send({ error: "write_failed" });
      }

      return { url: `/uploads/${finalName}` };
    }
  );

  // ---- GET /preview -------------------------------------------------------
  fastify.get(
    "/preview",
    {
      config: {
        rateLimit: { max: 60, timeWindow: "1 minute" }
      }
    },
    async (request, reply) => {
      const { url } = request.query;
      if (!url || typeof url !== "string") {
        return reply.code(400).send({ error: "missing_url" });
      }

      const validation = await validatePreviewUrl(url);
      if (!validation.ok) {
        return reply.code(400).send({ error: validation.error });
      }

      const dispatcher = buildPinnedAgent(validation.pinnedIp);

      let res;
      try {
        res = await fetch(url, {
          dispatcher,
          signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
          redirect: "manual" // redirects could escape the IP pin; refuse them
        });
      } catch (err) {
        request.log.warn({ err }, "preview_fetch_failed");
        return reply.code(500).send({ error: "fetch_failed" });
      }

      // Refuse redirects (3xx) — following them would defeat the IP pin.
      if (res.status >= 300 && res.status < 400) {
        return reply.code(400).send({ error: "redirect_not_allowed" });
      }

      const contentType = String(res.headers.get("content-type") || "").toLowerCase();
      if (!contentType.startsWith("text/html")) {
        return reply.code(400).send({ error: "unsupported_content_type" });
      }

      // Read body with a hard size cap. Abort the stream once exceeded.
      let totalBytes = 0;
      const chunks = [];
      try {
        const reader = res.body?.getReader?.();
        if (!reader) {
          return reply.code(500).send({ error: "fetch_failed" });
        }
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > PREVIEW_MAX_BYTES) {
            try {
              await reader.cancel();
            } catch { }
            return reply.code(500).send({ error: "fetch_failed" });
          }
          chunks.push(Buffer.from(value));
        }
      } catch (err) {
        request.log.warn({ err }, "preview_read_failed");
        return reply.code(500).send({ error: "fetch_failed" });
      }

      const html = Buffer.concat(chunks).toString("utf8");
      const $ = cheerio.load(html);

      const title =
        $('meta[property="og:title"]').attr("content") ||
        $('meta[name="twitter:title"]').attr("content") ||
        $("title").text() ||
        null;
      const description =
        $('meta[property="og:description"]').attr("content") ||
        $('meta[name="description"]').attr("content") ||
        $('meta[name="twitter:description"]').attr("content") ||
        null;
      const image =
        $('meta[property="og:image"]').attr("content") ||
        $('meta[name="twitter:image"]').attr("content") ||
        null;

      return { url, title, description, image };
    }
  );
}

async function safeUnlink(p) {
  try {
    await unlink(p);
  } catch { }
}
