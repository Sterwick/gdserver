
import http from "node:http";

const PORT = Number(process.env.PORT || 3000);

const TIMEOUT_MS = 20000;
const MAX_BODY_SIZE = 2 * 1024 * 1024;
const MAX_RESPONSE_SIZE = 20 * 1024 * 1024;

const ALLOWED_HOSTS = [
  "boomlings.com",
  "ngfiles.com",
  "newgrounds.com",
  "content.b-cdn.net"
  "surge.sh"
];

function isAllowedHost(hostname) {
  hostname = hostname.toLowerCase();

  return ALLOWED_HOSTS.some(domain =>
    hostname === domain ||
    hostname.endsWith("." + domain)
  );
}

function sendJSON(res, status, data) {
  if (res.headersSent) return;

  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  });

  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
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
    return sendJSON(res, 200, {
      status: "online",
      server: "GD Multi-Domain Proxy",
      allowedDomains: ALLOWED_HOSTS
    });
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return sendJSON(res, 405, {
      error: "Method not allowed"
    });
  }

  let target;

  try {
    const incoming = new URL(
      req.url,
      `http://${req.headers.host || "localhost"}`
    );

    if (incoming.pathname !== "/proxy") {
      return sendJSON(res, 404, {
        error: "Not found"
      });
    }

    const destination = incoming.searchParams.get("url");

    if (!destination) {
      return sendJSON(res, 400, {
        error: "Missing url parameter"
      });
    }

    target = new URL(destination);

    if (
      target.protocol !== "https:" ||
      !isAllowedHost(target.hostname) ||
      target.port ||
      target.username ||
      target.password
    ) {
      return sendJSON(res, 403, {
        error: "Destination not allowed"
      });
    }
  } catch {
    return sendJSON(res, 400, {
      error: "Invalid URL"
    });
  }

  const chunks = [];
  let bodySize = 0;

  try {
    for await (const chunk of req) {
      bodySize += chunk.length;

      if (bodySize > MAX_BODY_SIZE) {
        return sendJSON(res, 413, {
          error: "Request body too large"
        });
      }

      chunks.push(chunk);
    }
  } catch {
    return sendJSON(res, 400, {
      error: "Could not read request body"
    });
  }

  const body = Buffer.concat(chunks);

  const headers = {
    "User-Agent": req.headers["user-agent"] || "GeometryDash/2.2091",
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

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "POST" ? body : undefined,
      redirect: "manual",
      signal: controller.signal
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      return sendJSON(res, 502, {
        error: "Upstream redirect not followed",
        upstreamStatus: upstream.status
      });
    }

    const responseBuffer = Buffer.from(
      await upstream.arrayBuffer()
    );

    if (responseBuffer.length > MAX_RESPONSE_SIZE) {
      return sendJSON(res, 502, {
        error: "Upstream response too large"
      });
    }

    res.writeHead(upstream.status, {
      "Content-Type":
        upstream.headers.get("content-type") ||
        "application/octet-stream",
      "Content-Length": responseBuffer.length
    });

    res.end(responseBuffer);

  } catch (error) {
    sendJSON(res, 502, {
      error:
        error.name === "AbortError"
          ? "Upstream timeout"
          : "Upstream request failed",
      message: error.message
    });
  } finally {
    clearTimeout(timeout);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`GD proxy listening on port ${PORT}`);
});
