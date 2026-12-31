# gd-odproxy

A local adaptation of [Ale7208/gd-odproxy](https://github.com/Ale7208/gd-odproxy)
at `f174b2748d4c337d4d3fb0d220171b5e0e63d0e5`, for the HTTP transport from
[PR #212](https://github.com/Ale7208/Geometry-Dash-Webport/pull/212).

## Requirements

- Node.js 22 or newer
- No third-party npm dependencies

## Run locally

```sh
npm test
npm start
```

The server listens on `0.0.0.0:10000` by default. Set `PORT` to change the port.

## Configuration

Set `UPSTREAM_MODE` to select the upstream transport:

- `opendash` (default): use the public OpenDash HTTP endpoint for public reads
  and known public Boomlings lookup forms.
- `direct`: send all requests directly to approved upstream hosts.

Account/session requests and writes always go directly to the approved
upstream. They do not go through OpenDash. A server network rejected by
Boomlings may still be unable to handle those requests.

```sh
UPSTREAM_MODE=direct PORT=10000 npm start
```

Proxy requests use `/odproxy/<approved-host>/<path>?<query>`. `/healthz` and
`/health` check this process. Open `/diagnostics/boomlings` in a browser to
test a public level lookup and see the upstream response body. This is an
HTTP proxy; it does not provide a guest socket relay.

## Allowed upstream domains

The proxy accepts these domains and their subdomains: `boomlings.com`, `robtopgames.org`, `ngfiles.com`, `newgrounds.com`, `geometrydashfiles.b-cdn.net`, `geometrydashcontent.b-cdn.net`, `geometrydashfiles.com`, `geode-sdk.org`, `songfilehub.com`, and `gdmobilewrlist.com`. Redirect destinations are checked against the same allowlist.

The default browser origins include `gd.sterwickg.dev`,
`elisgdwebport2.surge.sh`, `gd-webport.pages.dev` and its previews, and
localhost/loopback. `ALLOWED_ORIGINS` adds comma-separated exact origins.
Opaque `null` origins are blocked unless explicitly added. Browser cookies
and hop-by-hop headers are not forwarded. Request bodies are limited to 32 MiB.

After deploying, set the public HTTPS origin in `gdOdproxyOrigin` in
`elisgdwebport2/index.html` and `GD_HOSTLESS` in the Geode test shell's
`index.html` (or use its `?odproxy=https://…` override). Use the origin alone,
without `/odproxy/`. Verify the diagnostics route and its CORS header from
the webport origin before publishing the frontend changes.

## Docker

```sh
docker build -t gd-odproxy .
docker run --rm -p 10000:10000 gd-odproxy
```

## Tests

```sh
npm test
```

Tests use Node.js's built-in test runner and do not require external services.

## License

No license has been specified. Third-party services and content remain the property of their respective owners.
