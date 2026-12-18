import test from 'node:test'
import assert from 'node:assert/strict'
import { createApix, ApixError } from '@diephp/vue-model'

function capture(t) {
  return t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true })).mock
}

test('hooks receive final JSON and merged headers in registration order', async t => {
  const fetchMock = capture(t)
  const api = createApix().setBaseUrl('https://example.test').setHeader('X-App', 'demo')
  api.transformRequest(async ctx => {
    assert.equal(ctx.method, 'POST')
    assert.equal(ctx.url, 'https://example.test/items')
    assert.equal(ctx.headers.get('Content-Type'), 'application/json')
    assert.equal(ctx.headers.get('X-App'), 'demo')
    assert.equal(ctx.headers.get('X-Local'), 'yes')
    assert.deepEqual(JSON.parse(ctx.body), { name: 'Ё', page: 2 })
    await Promise.resolve()
    ctx.body = JSON.stringify({ changed: true })
  }).transformRequest(({ headers, body }) => {
    headers.set('X-Signature', body)
  })
  const form = api.form({ name: 'before' })
  await form.post('/items', {
    headers: { 'X-Local': 'yes' },
    before: () => ({ name: 'Ё' }),
    params: { page: 2 },
  })
  const [, init] = fetchMock.calls[0].arguments
  assert.equal(init.body, '{"changed":true}')
  assert.equal(init.headers.get('X-Signature'), init.body)
})

test('model hooks see the query and keep concurrent headers separate', async t => {
  const fetchMock = capture(t)
  const api = createApix().transformRequest(async ({ url, headers, body }) => {
    assert.equal(body, undefined)
    headers.set('X-URL', url)
    await Promise.resolve()
  })
  const model = api.createModel('/items', { immediate: false, params: { page: 2 } })
  await Promise.all([model.reload(), api.get('/other')])
  assert.deepEqual(fetchMock.calls.map(call => call.arguments[0]).sort(), ['/items?page=2', '/other'])
  for (const { arguments: [url, init] } of fetchMock.calls) assert.equal(init.headers.get('X-URL'), url)
})

test('FormData is passed through without setting a multipart boundary', async t => {
  const fetchMock = capture(t)
  const data = new FormData()
  data.append('title', 'test')
  await createApix().transformRequest(({ body }) => {
    assert.ok(body instanceof FormData)
    body.append('extra', 'yes')
  }).post('/upload', { body: data })
  const [, init] = fetchMock.calls[0].arguments
  assert.equal(init.body.get('extra'), 'yes')
  assert.equal(init.headers.has('content-type'), false)
})

test('rejected hook prevents fetch and releases processing state', async t => {
  const fetchMock = capture(t)
  const api = createApix().transformRequest(async () => { throw new Error('Signing failed') })
  const onError = t.mock.fn()
  await assert.rejects(api.get('/items', { onError }), ApixError)
  assert.equal(fetchMock.callCount(), 0)
  assert.equal(onError.mock.callCount(), 1)
  assert.equal(api.processing, false)
})

test('stopping a model during a hook skips later hooks and fetch', async t => {
  const fetchMock = capture(t)
  const next = t.mock.fn()
  const api = createApix().transformRequest(async ({ signal }) => {
    await Promise.resolve()
    model.stop()
    assert.equal(signal.aborted, true)
  }).transformRequest(next)
  const model = api.createModel('/items', { immediate: false })
  await assert.rejects(model.reload(), { aborted: true })
  assert.equal(next.mock.callCount(), 0)
  assert.equal(fetchMock.callCount(), 0)
  assert.equal(api.processing, false)
})
