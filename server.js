
import http from "node:http";

const PORT = Number(process.env.PORT || 3000);
const HOST = "www.boomlings.com";
const PREFIX = "/database/";
const TIMEOUT_MS = 20000;
const MAX_BODY_SIZE = 2 * 1024 * 1024;

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  if (req.url === "/") {
    res.writeHead(200, {
      "Content-Type": "application/json"
    });

    return res.end(JSON.stringify({
      status: "online",
      server: "GD Boomlings Proxy"
    }));
  }

  if (req.method !== "GET" && req.method !== "POST") {
    res.writeHead(405);
    return res.end("Method not allowed");
  }

  if (!req.url.startsWith("/proxy?url=")) {
    res.writeHead(404);
    return res.end("Not found");
  }

  let target;

  try {
    const incoming = new URL(req.url, `http://${req.headers.host}`);
    target = new URL(incoming.searchParams.get("url"));

    if (
      target.protocol !== "https:" ||
      target.hostname !== HOST ||
      target.port ||
      !target.pathname.startsWith(PREFIX) ||
      target.username ||
      target.password
    ) {
      throw new Error("Destination not allowed");
    }
  } catch {
    res.writeHead(400);
    return res.end("Invalid or disallowed URL");
  }

  try {
    const chunks = [];
    let size = 0;

    for await (const chunk of req) {
      size += chunk.length;

      if (size > MAX_BODY_SIZE) {
        res.writeHead(413);
        return res.end("Request body too large");
      }

      chunks.push(chunk);
    }

    const body = Buffer.concat(chunks);

    const headers = {
      "User-Agent": "GeometryDash/2.2091",
      "Accept": req.headers.accept || "*/*"
    };

    if (req.headers["content-type"]) {
      headers["Content-Type"] = req.headers["content-type"];
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      TIMEOUT_MS
    );

    let upstream;

    try {
      upstream = await fetch(target, {
        method: req.method,
        headers,
        body: req.method === "POST" ? body : undefined,
        redirect: "manual",
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    const responseBody = Buffer.from(
      await upstream.arrayBuffer()
    );

    res.writeHead(upstream.status, {
      "Content-Type":
        upstream.headers.get("content-type") ||
        "application/octet-stream",
      "Content-Length": responseBody.length
    });

    res.end(responseBody);

  } catch (error) {
    if (res.headersSent) {
      return res.end();
    }

    const timedOut = error.name === "AbortError";

    res.writeHead(502, {
      "Content-Type": "application/json"
    });

    res.end(JSON.stringify({
      error: timedOut ? "Upstream timeout" : "Upstream request failed",
      message: error.message
    }));
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`GD proxy listening on port ${PORT}`);
});
