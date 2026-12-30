# GD odproxy

Standalone Node.js 22+ server for the Boomlings database routes used by the webport.
It connects directly to Boomlings. No API keys, third-party proxy, or npm dependencies are required.

## Publish

1. Choose a cloud provider that permits application proxies. [Hostless terms](https://hostless.cloud/terms)
   prohibit proxy services; get explicit approval before using Hostless.
   Upload this folder as the root of a Node web service or deploy the Dockerfile.
   Use `npm start` as the start command, `/health` for health checks, and HTTPS on the public domain.
   The server listens on the platform's `PORT` (default `3000`).
2. `ALLOWED_ORIGINS` defaults to `https://gd.sterwickg.dev`. To add another site,
   provide comma-separated origins with scheme and optional port, without trailing slashes.
3. In `elisgdwebport2/index.html` replace `https://YOUR-PROXY.example` with your service's
   HTTPS origin, without `/odproxy/`. Your deployment becomes first for public Boomlings
   requests and joins the account proxy rotation. Corsfix stays first for public requests
   while the placeholder is unchanged.
4. Publish the updated webport. Verify the deployed server from the browser console
   on your allowed site using the public lookup below. `/health` only checks the server process.

```js
const r = await fetch('https://YOUR-DEPLOYMENT.example/odproxy/www.boomlings.com/database/getGJLevels21.php', {
  method: 'POST',
  body: new URLSearchParams('gameVersion=22&binaryVersion=45&gdw=0&type=0&page=0&total=0&secret=Wmfd2893gb7')
});
console.log(r.status, /^1:\d+:2:[^:]+:5:/.test(await r.text())); // expected: 200 true
```

## Scope and operation

- `npm test` runs local routing tests without external requests.
- GET and form POST are restricted to `boomlings.com` and `www.boomlings.com`,
  under `/database/` and `/database/accounts/`. No audio, redirects, or arbitrary hosts.
- Request bodies are limited to 4 MiB. Upstream deadlines are 4.2 seconds for normal
  lookups and 15 seconds for `/database/accounts/`. There is a 32-request concurrency limit.
- Account data can pass through the service. Use only a deployment you control.
  Disable request body and query-string logging at the host. Origin checks are browser
  access controls, not authentication. Configure rate limits at your hosting provider.
- Hosting networks and cold starts affect availability and speed. Check the live lookup
  before relying on a deployment. The server returns upstream errors without retrying writes.
