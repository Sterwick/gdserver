import test from "node:test";
import assert from "node:assert/strict";
import { createProxyHandler, createProxyServer } from "./server.mjs";
import http from "node:http";

const base = "https://gd-webport-proxy.example/odproxy/";

test("health endpoint responds without contacting an upstream", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => { throw new Error("unexpected fetch"); } });
  const response = await handler(new Request("https://proxy.example/healthz"));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("maps OpenDash-style routes and preserves query, method, body and content type", async () => {
  let captured;
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url, init) => {
    captured = { url, method: init.method, body: init.body, contentType: init.headers.get("content-type") };
    return new Response("-1", { status: 200, headers: { "Content-Type": "text/plain" } });
  }});
  const response = await handler(new Request(base + "www.boomlings.com/database/getGJLevels21.php?type=0", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Origin": "https://gd-webport.pages.dev" },
    body: "gameVersion=22&binaryVersion=51",
  }));
  assert.equal(captured.url, "https://www.boomlings.com/database/getGJLevels21.php?type=0");
  assert.equal(captured.method, "POST");
  assert.equal(await new Response(captured.body).text(), "gameVersion=22&binaryVersion=51");
  assert.equal(captured.contentType, "application/x-www-form-urlencoded");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "-1");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

test("routes approved requests through OpenDash when configured as the upstream", async () => {
  let captured;
  const handler = createProxyHandler({ upstreamMode: "opendash", fetchImpl: async (url, init) => {
    captured = { url, origin: init.headers.get("origin"), referer: init.headers.get("referer"), method: init.method };
    return new Response("-1", { status: 200 });
  }});
  const response = await handler(new Request(base + "www.boomlings.com/database/getGJLevels21.php?type=0", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "gameVersion=22",
  }));
  assert.equal(captured.url, "https://opendashweb.com/odproxy/www.boomlings.com/database/getGJLevels21.php?type=0");
  assert.equal(captured.origin, null);
  assert.equal(captured.referer, null);
  assert.equal(captured.method, "POST");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "-1");
});


test("routes the legacy Geometry Dash content CDN directly when OpenDash is the configured upstream", async () => {
  let captured;
  const handler = createProxyHandler({ upstreamMode: "opendash", fetchImpl: async (url, init) => {
    captured = { url, method: init.method };
    return new Response("legacy audio", { status: 200, headers: { "Content-Type": "audio/mpeg" } });
  }});
  const response = await handler(new Request(base + "geometrydashcontent.b-cdn.net/legacy/song.mp3"));
  assert.equal(captured.url, "https://geometrydashcontent.b-cdn.net/legacy/song.mp3");
  assert.equal(captured.method, "GET");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/mpeg");
  assert.equal(await response.text(), "legacy audio");
});

test("uses OpenDash by default when no upstream mode is configured", async () => {
  let capturedUrl;
  const handler = createProxyHandler({ fetchImpl: async (url) => {
    capturedUrl = url;
    return new Response("-1", { status: 200 });
  }});
  const response = await handler(new Request(base + "www.boomlings.com/database/getGJLevels21.php"));
  assert.equal(capturedUrl, "https://opendashweb.com/odproxy/www.boomlings.com/database/getGJLevels21.php");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "-1");
});
test("supports host-only paths and read-only GET requests", async () => {
  let captured;
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url, init) => {
    captured = { url, method: init.method };
    return new Response("ok");
  }});
  const response = await handler(new Request(base + "boomlings.com"));
  assert.equal(captured.url, "https://boomlings.com/");
  assert.equal(captured.method, "GET");
  assert.equal(await response.text(), "ok");
});

test("rejects arbitrary hosts and host lookalikes before fetching", async () => {
  let calls = 0;
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => { calls++; return new Response("bad"); } });
  for (const path of ["evil.test/a", "boomlings.com.evil.test/a", "evilboomlings.com/a"]) {
    const response = await handler(new Request(base + path));
    assert.equal(response.status, 403);
  }
  assert.equal(calls, 0);
});

test("accepts Geometry Dash and Newgrounds service subdomains", async () => {
  const seen = [];
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url) => { seen.push(new URL(url).hostname); return new Response("ok"); } });
  for (const host of ["www.boomlings.com", "robtopgames.org", "audio.ngfiles.com", "www.newgrounds.com", "geometrydashfiles.b-cdn.net", "geometrydashcontent.b-cdn.net", "api.geode-sdk.org"]) {
    const response = await handler(new Request(base + host + "/"));
    assert.equal(response.status, 200, host);
  }
  assert.equal(seen.length, 7);
});

test("handles preflight for Pages previews, Surge and localhost", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => { throw new Error("preflight reached upstream"); } });
  for (const origin of ["https://gd-webport.pages.dev", "https://feat-preview.gd-webport.pages.dev", "https://elisgdwebport2.surge.sh", "http://127.0.0.1:8766"]) {
    const response = await handler(new Request(base + "www.boomlings.com/test.php", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("access-control-allow-methods"), /POST/);
  }
});

test("rejects unrelated browser origins", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => new Response("unexpected") });
  const response = await handler(new Request(base + "www.boomlings.com/", {
    headers: { Origin: "https://attacker.example" },
  }));
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("health is readable in Surge and old relay routes are absent", async () => {
  const handler = createProxyHandler({fetchImpl:async()=>{throw new Error("unexpected fetch");}});
  const origin = "https://elisgdwebport2.surge.sh";
  const health = await handler(new Request("https://proxy.example/healthz", {headers:{Origin:origin}}));
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "*");
  assert.equal((await handler(new Request("https://proxy.example/vnet",{method:"POST",headers:{Origin:origin}}))).status,404);
});

test("account forms bypass the optional public OpenDash transport", async () => {
  let seen;
  const handler=createProxyHandler({upstreamMode:"opendash",fetchImpl:async url=>{seen=url;return new Response("ok");}});
  const result=await handler(new Request(base+"www.boomlings.com/database/getGJLevels21.php",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:"gjp2=fixture"
  }));
  assert.equal(result.status,200);
  assert.equal(seen,"https://www.boomlings.com/database/getGJLevels21.php");
});

test("the three content lookups use the public transport, but death-data uploads stay direct", async () => {
  const form = "levelID=6508283&levelVersion=1&secret=fixture";
  const lookups = ["getCustomContentURL.php", "getGJContentStatus.php", "getGJDeathData.php"];
  const direct = ["uploadGJDeathData.php", "getGJDeathData.php"];
  const seen = [];
  const handler = createProxyHandler({ upstreamMode: "opendash", fetchImpl: async (url, init) => {
    seen.push([url, init.method, init.body.toString()]);
    return new Response("ok");
  }});
  for (const [path, body] of [
    ...lookups.map(path => [path, form]),
    [direct[0], form + "&data=fixture"],
    [direct[1], form + "&gjp2=fixture"],
  ]) {
    const response = await handler(new Request(base + "www.boomlings.com/database/" + path, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }));
    assert.equal(response.status, 200);
  }
  assert.deepEqual(seen, [
    ...lookups.map(path => ["https://opendashweb.com/odproxy/www.boomlings.com/database/" + path, "POST", form]),
    ["https://www.boomlings.com/database/" + direct[0], "POST", form + "&data=fixture"],
    ["https://www.boomlings.com/database/" + direct[1], "POST", form + "&gjp2=fixture"],
  ]);
});

test("daily levels, lists, and guest challenges are public; account challenges and login stay direct", async () => {
  const cases = [
    ["getGJDailyLevel.php", "type=0&secret=fixture", true],
    ["getGJLevelLists.php", "type=0&page=0&secret=fixture", true],
    ["getGJChallenges.php", "accountID=0&secret=fixture", true],
    ["getGJChallenges.php", "accountID=42&secret=fixture", false],
    ["getGJChallenges.php?AccountID=42", "secret=fixture", false],
    ["getGJChallenges.php", "gjp2=fixture&secret=fixture", false],
    ["accounts/loginGJAccount.php", "userName=fixture&gjp2=fixture", false],
  ];
  let forwarded;
  const handler = createProxyHandler({ upstreamMode: "opendash", fetchImpl: async (url, init) => {
    forwarded = [url, init.method, init.body?.toString()];
    return new Response("ok");
  }});
  for (const [path, body, publicRead] of cases) {
    const target = "www.boomlings.com/database/" + path;
    const response = await handler(new Request(base + target, {
      method: "POST", body: new URLSearchParams(body),
    }));
    assert.equal(response.status, 200);
    const prefix = publicRead ? "https://opendashweb.com/odproxy/" : "https://";
    assert.deepEqual(forwarded, [prefix + target, "POST", body]);
  }
  const login = "www.boomlings.com/database/accounts/loginGJAccount.php";
  assert.equal((await handler(new Request(base + login))).status, 200);
  assert.deepEqual(forwarded, ["https://" + login, "GET", undefined]);
});

test("a cross-origin 307 never retransmits the request body", async () => {
  let count=0;
  const handler=createProxyHandler({upstreamMode:"direct",fetchImpl:async ()=>{
    count++;
    return new Response(null,{status:307,headers:{Location:"https://robtopgames.org/" }});
  }});
  const result=await handler(new Request(base+"www.boomlings.com/database/start.php",{method:"POST",body:"password=fixture"}));
  assert.equal(result.status,502);
  assert.equal(count,1);
});

test("follows redirects only within the allowed host list", async () => {
  const calls = [];
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url, init) => {
    calls.push({ url, method: init.method });
    if (calls.length === 1) return new Response(null, { status: 302, headers: { Location: "/database/next.php" } });
    return new Response("redirected");
  }});
  const response = await handler(new Request(base + "www.boomlings.com/database/start.php", { method: "POST", body: "x=1" }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "redirected");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://www.boomlings.com/database/next.php");
  assert.equal(calls[1].method, "GET");
});

test("blocks redirects to unapproved hosts", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () =>
    new Response(null, { status: 302, headers: { Location: "https://attacker.example/collect" } })
  });
  const response = await handler(new Request(base + "www.boomlings.com/start.php"));
  assert.equal(response.status, 502);
  assert.match(await response.text(), /redirect target is not allowed/i);
});

test("does not forward browser cookies or origin headers upstream", async () => {
  let captured;
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url, init) => {
    captured = init.headers;
    return new Response("ok");
  }});
  await handler(new Request(base + "www.boomlings.com/", {
    headers: { Cookie: "session=private", Origin: "https://gd-webport.pages.dev", Referer: "https://gd-webport.pages.dev/" },
  }));
  assert.equal(captured.has("cookie"), false);
  assert.equal(captured.has("origin"), false);
  assert.equal(captured.has("referer"), false);
});

test("preserves upstream status and safe headers while removing cookies", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => new Response("upstream error", {
    status: 503,
    headers: { "Content-Type": "text/plain", "X-Upstream": "yes", "Set-Cookie": "session=private" },
  }) });
  const response = await handler(new Request(base + "www.boomlings.com/"));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("x-upstream"), "yes");
  assert.equal(response.headers.get("set-cookie"), null);
});


test("strips sensitive custom headers when a redirect changes origin", async () => {
  const calls = [];
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async (url, init) => {
    calls.push({ url, headers: new Headers(init.headers) });
    if (calls.length === 1) return new Response(null, {
      status: 302,
      headers: { Location: "https://audio.ngfiles.com/file.mp3" },
    });
    return new Response("audio");
  }});
  const response = await handler(new Request(base + "www.boomlings.com/start.php", {
    headers: {
      Authorization: "Bearer private",
      "X-API-Key": "private-key",
      "X-Auth-Token": "private-token",
      "X-Session-Token": "private-session",
      "X-Trace-Id": "trace-123",
    },
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  for (const name of ["authorization", "x-api-key", "x-auth-token", "x-session-token"]) {
    assert.equal(calls[1].headers.has(name), false, name);
  }
  assert.equal(calls[1].headers.get("x-trace-id"), "trace-123");
});

test("rejects request bodies larger than the 32 MiB limit", async () => {
  const handler = createProxyHandler({ upstreamMode: "direct", fetchImpl: async () => {
    throw new Error("oversized body reached upstream");
  }});
  const body = "x".repeat(32 * 1024 * 1024 + 1);
  const response = await handler(new Request(base + "www.boomlings.com/upload.php", {
    method: "POST",
    body,
  }));
  assert.equal(response.status, 413);
  assert.match(await response.text(), /too large/i);
});

test("aborts an upstream request when the HTTP client disconnects", async () => {
  let upstreamSignal;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const server = createProxyServer({
    fetchImpl: async (_url, init) => {
      upstreamSignal = init.signal;
      markStarted();
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      });
    },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const request = http.get({
    host: "127.0.0.1",
    port: address.port,
    path: "/odproxy/www.boomlings.com/database/getGJLevels21.php",
  });
  request.on("error", () => {});
  await started;
  request.destroy();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(upstreamSignal.aborted, true);
  await new Promise(resolve => server.close(resolve));
});
