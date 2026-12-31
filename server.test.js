const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createServer } = require('./server');

test('odproxy routing and isolation', async t => {
  const requests = [];
  const server = createServer(async request => {
    requests.push(request);
    return Object.assign(Readable.from(['fixture']), {
      statusCode: request.path.includes('redirect') ? 302 : 200
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const path = '/odproxy/www.boomlings.com/database/getGJLevels21.php?page=2';
  const headers = { Origin: 'https://gd.sterwickg.dev' };
  assert.equal((await fetch(base + '/health')).status, 200);
  const surge = { Origin: 'https://elisgdwebport2.surge.sh' };
  for (const method of ['GET', 'OPTIONS']) {
    const health = await fetch(base + '/health', {method, headers: surge});
    assert.equal(health.status, method === 'GET' ? 200 : 204);
    assert.equal(health.headers.get('access-control-allow-origin'), surge.Origin);
  }
  assert.equal((await fetch(base + '/health', {method:'POST',headers:surge})).status, 405);
  assert.equal((await fetch(base + path)).status, 403);
  assert.equal((await fetch(base + path, {headers:{Origin:'https://example.org'}})).status, 403);
  assert.equal((await fetch(base + path, {headers,method:'OPTIONS'})).status, 204);
  assert.equal((await fetch(base + path, {headers,method:'DELETE'})).status, 405);
  for (const host of ['example.org','www.boomlings.com@localhost','www.boomlings.com:8080']) {
    assert.equal((await fetch(base + path.replace('www.boomlings.com',host), {headers})).status, 404);
  }
  assert.equal(requests.length, 0);
  for (const origin of ['http://localhost', 'https://localhost:5173', 'http://localhost:8080',
    'https://elisgdwebport2.surge.sh', 'http://elisgdwebport2.surge.sh',
    'blob:https://example.org/id', 'blob:null/id']) {
    for (const method of ['OPTIONS', 'POST']) {
      const result = await fetch(base + path, { method, headers: { Origin: origin } });
      assert.equal(result.status, method === 'OPTIONS' ? 204 : 200);
      assert.equal(result.headers.get('access-control-allow-origin'), origin);
      await result.text();
    }
  }
  for (const origin of ['null', 'http://localhost:99999', 'http://localhost.example.org',
    'https://elisgdwebport2.surge.sh.example.org', 'https://example.org/blob:']) {
    assert.equal((await fetch(base + path, { headers: { Origin: origin } })).status, 403);
  }
  requests.length = 0;
  const response = await fetch(base + path, {headers,method:'POST',body:'foo=a%20b'});
  assert.equal(response.headers.get('access-control-allow-origin'), headers.Origin);
  assert.equal(await response.text(), 'fixture');
  assert.equal(requests[0].path, '/database/getGJLevels21.php?page=2');
  assert.equal(requests[0].body.toString(), 'foo=a%20b');
  assert.equal((await fetch(base + path.replace('getGJLevels21','redirect'), {headers})).status, 502);
  assert.equal((await fetch(base + path.replace('getGJLevels21','accounts/loginGJAccount'), {headers,method:'POST',body:'test=1'})).status, 200);
  const diagnostic = await fetch(base + '/diagnostics/boomlings');
  assert.equal(diagnostic.status, 200);
  assert.match(diagnostic.headers.get('content-type'), /^text\/plain/);
  assert.equal(await diagnostic.text(), 'fixture');
  assert.equal(requests.at(-1).path, '/database/getGJLevels21.php');
  assert.equal(requests.at(-1).method, 'POST');
  assert.match(requests.at(-1).body.toString(), /(?:^|&)page=0(?:&|$)/);
  assert.equal((await fetch(base + '/diagnostics/boomlings', {method:'POST'})).status, 405);
});
