export function requireApiKey(request, reply) {
  const expected = process.env.API_KEY;
  if (!expected) return;

  const provided = request.headers["x-api-key"];
  if (!provided || provided !== expected) {
    return reply.code(401).send({ error: "invalid_api_key" });
  }
}