
import http from "node:http";
import { Readable } from "node:stream";

const PREFIX = "/odproxy/";
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_REDIRECTS = 8;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const ROOTS = Object.freeze([
  "boomlings.com",
  "robtopgames.org",
  "ngfiles.com",
  "newgrounds.com",
  "geometrydashfiles.b-cdn.net",
  "geometrydashcontent.b-cdn.net",
  "geometrydashfiles.com",
  "geode-sdk.org",
  "songfilehub.com",
  "gdmobilewrlist.com"
]);

const REQUEST_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate",
  "proxy-authorization", "te", "trailer",
  "transfer-encoding", "upgrade", "host",
  "content-length", "accept-encoding",
  "origin", "referer", "cookie", "cookie2", "expect"
]);

const RESPONSE_HOP = new Set([
  ...REQUEST_HOP,
  "content-encoding", "set-cookie", "set-cookie2"
]);

const DEFAULT_ORIGINS = [
  "https://gd.sterwickg.dev",
  "https://gd-webport.pages.dev",
  "https://elisgdwebport2.surge.sh",
  "http://elisgdwebport2.surge.sh",
  "https://gd-webport.pages.dev"
];

const PRIVATE_FIELD =
  /(?:auth|token|api[-_]?key|session|csrf|xsrf|credential|password|^gjp2?$)/i;

// Account endpoints must ALWAYS bypass OpenDash.
const ACCOUNT_ENDPOINTS =
  /^\/database\/accounts\/(?:loginGJAccount|openedRegister|getGJAccountComments20|registerGJAccount|backupGJAccountNew|syncGJAccountNew|updateGJAccSettings20|getAccountURL)\.php$/i;

// Public endpoints eligible for OpenDash.
const PUBLIC_BOOMLINGS_FORM =
  /^\/database\/(?:getCustomContentURL|getGJRewards|rateGJStars211|rateGJDemon21|getGJ(?:Levels21|Comments21|SongInfo|UserInfo20|Users20|MapPacks21|Gauntlets21|LevelScores211|Scores20|ContentStatus|DeathData|DailyLevel|LevelLists|Challenges|SongUsage)|downloadGJLevel22)\.php$/i;

const CHALLENGES_FORM =
  /^\/database\/getGJChallenges\.php$/i;

const configuredOrigins = value =>
  new Set([
    ...DEFAULT_ORIGINS,
    ...value.split(",").map(origin => origin.trim()).filter(Boolean)
  ]);

export function isAllowedHost(value) {
  let host = String(value || "").toLowerCase();

  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.length > 253) return false;

  const labels = host.split(".");

  if (labels.some(x =>
    !x ||
    x.length > 63 ||
    !/^[a-z0-9-]+$/.test(x) ||
    x.startsWith("-") ||
    x.endsWith("-")
  )) return false;

  return ROOTS.some(root =>
    host === root || host.endsWith("." + root)
  );
}

export function resolveUpstreamUrl(requestUrl) {
  const incoming = new URL(requestUrl);

  if (!incoming.pathname.startsWith(PREFIX))
    throw new TypeError("Outside proxy route");

  const rest = incoming.pathname.slice(PREFIX.length);
  const slash = rest.indexOf("/");

  const host = (slash < 0 ? rest : rest.slice(0, slash)).toLowerCase();
  const path = slash < 0 ? "/" : rest.slice(slash);

  if (!isAllowedHost(host))
    throw new TypeError("Upstream host is not allowed");

  const target = new URL("https://" + host + path + incoming.search);

  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.port ||
    target.hostname !== host
  ) throw new TypeError("Invalid upstream authority");

  return target;
}

function allowedOrigin(origin, extraOrigins) {
  if (!origin || extraOrigins.has(origin)) return true;

  if (origin.startsWith("blob:")) {
    try {
      const parent = new URL(origin).origin;
      return parent !== "null" && allowedOrigin(parent, extraOrigins);
    } catch {
      return false;
    }
  }

  try {
    const u = new URL(origin);

    const pages =
      u.hostname === "gd-webport.pages.dev" ||
      u.hostname.endsWith(".gd-webport.pages.dev");

    const local =
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
      (u.protocol === "http:" || u.protocol === "https:");

    return u.origin === origin &&
      ((u.protocol === "https:" && pages) || local);
  } catch {
    return false;
  }
}

function errorResponse(message, status, request, allowCors = true) {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });

  const origin = request.headers.get("Origin");

  headers.set("Vary", "Origin");

  if (allowCors && origin)
    headers.set("Access-Control-Allow-Origin", "*");

  return new Response(message, { status, headers });
}

function corsHeaders(request) {
  const h = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": [
      ...METHODS, "OPTIONS"
    ].join(", "),
    "Access-Control-Max-Age": "86400",
    "Access-Control-Expose-Headers":
      "Content-Type, Content-Length, Location",
    "Cache-Control": "no-store"
  });

  const requested =
    request.headers.get("Access-Control-Request-Headers");

  if (requested) {
    const names = requested
      .split(",")
      .map(x => x.trim().toLowerCase());

    if (names.some(x => !/^[a-z0-9-]+$/.test(x)))
      throw new TypeError("Invalid CORS header");

    h.set("Access-Control-Allow-Headers", names.join(", "));
  } else {
    h.set(
      "Access-Control-Allow-Headers",
      "content-type, authorization, x-requested-with"
    );
  }

  return h;
}

function requestHeaders(request) {
  const h = new Headers(request.headers);

  for (const name of (h.get("connection") || "")
    .split(",").map(name => name.trim()).filter(Boolean)) {
    h.delete(name);
  }

  for (const name of [...h.keys()]) {
    const lower = name.toLowerCase();

    if (
      REQUEST_HOP.has(lower) ||
      lower.startsWith("cf-") ||
      lower.startsWith("sec-") ||
      lower.startsWith("x-forwarded-")
    ) h.delete(name);
  }

  return h;
}

function responseHeaders(response, request) {
  const h = new Headers(response.headers);

  for (const name of (h.get("connection") || "")
    .split(",").map(name => name.trim()).filter(Boolean)) {
    h.delete(name);
  }

  for (const name of [...h.keys()]) {
    const lower = name.toLowerCase();

    if (
      RESPONSE_HOP.has(lower) ||
      lower.startsWith("cf-") ||
      lower.startsWith("access-control-")
    ) h.delete(name);
  }

  const origin = request.headers.get("Origin");

  if (origin) {
    h.set("Access-Control-Allow-Origin", "*");
    h.set(
      "Access-Control-Expose-Headers",
      "Content-Type, Content-Length, Location"
    );
  }

  h.set("Cache-Control", "no-store");
  h.append("Vary", "Origin");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Content-Security-Policy", "sandbox");

  return h;
}

async function readBody(request, limit = MAX_BODY_BYTES) {
  if (!request.body) return undefined;

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      total += value.byteLength;

      if (total > limit) {
        await reader.cancel();
        throw new RangeError("Request body too large");
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

async function fetchRedirects(
  fetchImpl,
  initialUrl,
  method,
  headers,
  body,
  signal
) {
  let target = initialUrl;
  let currentMethod = method;
  let currentBody = body;
  let currentHeaders = new Headers(headers);

  for (let redirects = 0; ; redirects++) {
    const response = await fetchImpl(target.href, {
      method: currentMethod,
      headers: currentHeaders,
      body:
        currentMethod === "GET" || currentMethod === "HEAD"
          ? undefined
          : currentBody,
      redirect: "manual",
      signal
    });

    const location = response.headers.get("Location");

    if (!REDIRECTS.has(response.status) || !location)
      return response;

    if (redirects >= MAX_REDIRECTS) {
      try {
        await response.body?.cancel();
      } catch {}

      return new Response("Too many upstream redirects.", {
        status: 508
      });
    }

    const next = new URL(location, target);

    if (
      next.protocol !== "https:" ||
      next.username ||
      next.password ||
      next.port ||
      !isAllowedHost(next.hostname)
    ) {
      try {
        await response.body?.cancel();
      } catch {}

      return new Response(
        "Upstream redirect target is not allowed.",
        { status: 502 }
      );
    }

    if (next.origin !== target.origin) {
      for (const name of [...currentHeaders.keys()]) {
        if (
          /^(authorization|proxy-authorization|cookie2?)$|(?:auth|token|secret|api[-_]?key|session|csrf|xsrf|credential|password)/i.test(name)
        ) currentHeaders.delete(name);
      }
    }

    if (
      next.origin !== target.origin &&
      currentBody?.length &&
      (
        response.status === 307 ||
        response.status === 308 ||
        (response.status !== 303 && currentMethod !== "POST")
      )
    ) {
      await response.body?.cancel().catch(() => {});

      return new Response(
        "Cross-origin redirect cannot replay a request body.",
        { status: 502 }
      );
    }

    if (
      response.status === 303 ||
      (
        (response.status === 301 || response.status === 302) &&
        currentMethod === "POST"
      )
    ) {
      currentMethod = "GET";
      currentBody = undefined;
      currentHeaders.delete("content-type");
      currentHeaders.delete("content-encoding");
    }

    try {
      await response.body?.cancel();
    } catch {}

    target = next;
  }
}

export function createProxyHandler({
  fetchImpl = globalThis.fetch,
  upstreamMode = process.env.UPSTREAM_MODE || "opendash",
  origins = process.env.ALLOWED_ORIGINS || "",
  timeoutMs = 12000
} = {}) {
  if (!["direct", "opendash"].includes(upstreamMode))
    throw new TypeError("UPSTREAM_MODE must be direct or opendash");

  const extraOrigins = configuredOrigins(origins);

  const selectedFetch = upstreamMode === "opendash"
    ? (url, init) => {
        const target = new URL(url);

        // Keep the geometrydashcontent CDN direct.
        if (
          target.hostname === "geometrydashcontent.b-cdn.net" ||
          target.hostname.endsWith(".geometrydashcontent.b-cdn.net")
        ) {
          return fetchImpl(target.href, init);
        }

        const bridgeUrl =
          "https://opendashweb.com/odproxy/" +
          target.hostname +
          target.pathname +
          target.search;

        return fetchImpl(bridgeUrl, init);
      }
    : fetchImpl;

  return async function handle(request) {
    const incoming = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (!allowedOrigin(origin, extraOrigins))
      return errorResponse(
        "Origin is not allowed.",
        403,
        request,
        false
      );

    if (
      ["/healthz", "/health"].includes(incoming.pathname) &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      return errorResponse(
        request.method === "HEAD" ? null : "ok",
        200,
        request
      );
    }

    const diagnostic =
      incoming.pathname === "/diagnostics/boomlings" &&
      request.method === "GET";

    let target;

    if (!diagnostic) {
      if (!incoming.pathname.startsWith(PREFIX))
        return errorResponse("Unknown route.", 404, request);

      try {
        target = resolveUpstreamUrl(request.url);
      } catch {
        return errorResponse(
          "Upstream host is not allowed.",
          403,
          request
        );
      }
    }

    if (
      request.method === "OPTIONS" &&
      request.headers.has("Access-Control-Request-Method")
    ) {
      const method = request.headers
        .get("Access-Control-Request-Method")
        .toUpperCase();

      if (!METHODS.has(method))
        return errorResponse(
          "Requested method is not allowed.",
          405,
          request
        );

      try {
        return new Response(null, {
          status: 204,
          headers: corsHeaders(request)
        });
      } catch {
        return errorResponse(
          "Invalid CORS request.",
          400,
          request
        );
      }
    }

    if (!METHODS.has(request.method))
      return errorResponse(
        "Method is not allowed.",
        405,
        request
      );

    let body;

    try {
      body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await readBody(request);
    } catch (error) {
      if (error instanceof RangeError)
        return errorResponse(
          "Request body is too large.",
          413,
          request
        );

      throw error;
    }

    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([
      request.signal,
      deadline
    ]);

    try {
      const headers = requestHeaders(request);
      const method = diagnostic ? "POST" : request.method;

      if (diagnostic) {
        target = new URL(
          "https://www.boomlings.com/database/getGJLevels21.php"
        );

        headers.set(
          "Content-Type",
          "application/x-www-form-urlencoded"
        );

        body = Buffer.from(
          "gameVersion=22&binaryVersion=45&gdw=0&type=0&page=0&total=0&secret=Wmfd2893gb7"
        );
      }

      const fields =
        body &&
        /^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(
          headers.get("content-type") || ""
        )
          ? new URLSearchParams(Buffer.from(body).toString("utf8"))
          : null;

      const accountChallenges =
        CHALLENGES_FORM.test(target.pathname) &&
        [...(fields ?? []), ...target.searchParams].some(
          ([name, value]) =>
            /^accountid$/i.test(name) &&
            value.trim() !== "" &&
            value.trim() !== "0"
        );

      const publicForm =
        method === "POST" &&
        fields &&
        /(?:^|\.)boomlings\.com$/.test(target.hostname) &&
        PUBLIC_BOOMLINGS_FORM.test(target.pathname) &&
        ![...fields.keys()].some(name =>
          PRIVATE_FIELD.test(name)
        );

      // Explicit account endpoint detection.
      const accountEndpoint =
        ACCOUNT_ENDPOINTS.test(target.pathname) ||
        /^\/database\/accounts(?:\/|$)/i.test(target.pathname);

      // Account data and private requests must NEVER use OpenDash.
      const privateRequest =
        accountEndpoint ||
        accountChallenges ||
        [...headers.keys(), ...target.searchParams.keys()].some(
          name => PRIVATE_FIELD.test(name) || /secret/i.test(name)
        );

      // Public GET/HEAD requests and approved public POST requests
      // may use OpenDash. Everything else goes directly upstream.
      const transport =
        !privateRequest &&
        (
          method === "GET" ||
          method === "HEAD" ||
          publicForm
        )
          ? selectedFetch
          : fetchImpl;

      const upstream = await fetchRedirects(
        transport,
        target,
        method,
        headers,
        body,
        signal
      );

      const outgoingHeaders =
        responseHeaders(upstream, request);

      if (diagnostic)
        outgoingHeaders.set(
          "Content-Type",
          "text/plain; charset=utf-8"
        );

      return new Response(
        [204, 205, 304].includes(upstream.status)
          ? null
          : upstream.body,
        {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: outgoingHeaders
        }
      );
    } catch (error) {
      if (request.signal.aborted) throw error;

      if (deadline.aborted)
        return errorResponse(
          "Upstream request timed out.",
          504,
          request
        );

      return errorResponse(
        "Upstream request failed.",
        502,
        request
      );
    }
  };
}

async function readIncomingBody(
  request,
  limit = MAX_BODY_BYTES
) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;

    if (total > limit) {
      const error = new RangeError("Request body too large");
      error.statusCode = 413;
      throw error;
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks, total);
}

function writeResponse(response, outgoing) {
  outgoing.writeHead(
    response.status,
    Object.fromEntries(response.headers)
  );

  if (!response.body) {
    outgoing.end();
    return;
  }

  const stream = Readable.fromWeb(response.body);

  stream.on("error", () => outgoing.destroy());
  stream.pipe(outgoing);
}

export function createProxyServer(options = {}) {
  const handler = createProxyHandler(options);

  const extraOrigins = configuredOrigins(
    options.origins ?? process.env.ALLOWED_ORIGINS ?? ""
  );

  const server = http.createServer(async (incoming, outgoing) => {
    const abort = new AbortController();

    incoming.once("aborted", () => abort.abort());

    outgoing.once("close", () => {
      if (!outgoing.writableEnded) abort.abort();
    });

    try {
      const headers = new Headers(incoming.headers);

      for (const name of [
        "host",
        "transfer-encoding",
        "expect"
      ]) headers.delete(name);

      const method = incoming.method || "GET";

      const url = new URL(
        incoming.url || "/",
        "http://localhost"
      );

      if (!allowedOrigin(headers.get("origin"), extraOrigins)) {
        incoming.resume();

        return writeResponse(
          errorResponse(
            "Origin is not allowed.",
            403,
            new Request(url, { headers }),
            false
          ),
          outgoing
        );
      }

      if (
        Number(headers.get("content-length")) >
        MAX_BODY_BYTES
      ) {
        incoming.resume();

        return writeResponse(
          errorResponse(
            "Request body is too large.",
            413,
            new Request(url, { headers })
          ),
          outgoing
        );
      }

      const body =
        method === "GET" || method === "HEAD"
          ? undefined
          : await readIncomingBody(incoming);

      const request = new Request(url, {
        method,
        headers,
        body,
        signal: abort.signal
      });

      writeResponse(
        await handler(request),
        outgoing
      );
    } catch (error) {
      if (outgoing.destroyed) return;

      const status = error?.statusCode === 413 ? 413 : 400;

      const headers = {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        Vary: "Origin"
      };

      if (
        incoming.headers.origin &&
        allowedOrigin(incoming.headers.origin, extraOrigins)
      ) {
        headers["Access-Control-Allow-Origin"] = "*";
      }

      outgoing.writeHead(status, headers);

      outgoing.end(
        status === 413
          ? "Request body is too large."
          : "Invalid proxy request."
      );
    }
  });

  server.headersTimeout = 30000;
  server.requestTimeout = 120000;
  server.keepAliveTimeout = 5000;

  return server;
}

if (
  process.argv[1] &&
  import.meta.url === new URL(process.argv[1], "file:").href
) {
  const server = createProxyServer();
  const port = Number(process.env.PORT) || 10000;

  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(
      "Geometry Dash proxy listening on port " + port + "\n"
    );
  });

  const shutdown = () =>
    server.close(() => process.exit(0));

  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
