import test from 'node:test';
import assert from 'node:assert/strict';
import { createDynamoRepo } from '../src/lib/repo-dynamo.js';

// A fake document client that records commands. It checks request shape, not DynamoDB behaviour:
// run the AWS guide's smoke test against a real table for that.
function fake(handler = async () => ({})) {
  const sent = [];
  return { sent, send: async (cmd) => { sent.push(cmd); return handler(cmd); } };
}

test('transition builds a conditional update and maps a failed condition to false', async () => {
  const c = fake(async () => { const e = new Error('x'); e.name = 'ConditionalCheckFailedException'; throw e; });
  const repo = createDynamoRepo('T', c);
  const ok = await repo.transition('GROUP#1', 'META', ['open', 'drawn'], 'drawing', { drawVersion: 2 });
  assert.equal(ok, false);
  const input = c.sent[0].input;
  assert.equal(input.TableName, 'T');
  assert.equal(input.ConditionExpression, '#s IN (:f0, :f1)');
  assert.match(input.UpdateExpression, /^SET #s = :to, #p0 = :p0$/);
  assert.equal(input.ExpressionAttributeNames['#s'], 'status');
  assert.deepEqual([input.ExpressionAttributeValues[':f0'], input.ExpressionAttributeValues[':f1']], ['open', 'drawn']);
});

test('putIfAbsent returns false on a conflict and rethrows other errors', async () => {
  const lost = createDynamoRepo('T', fake(async () => { const e = new Error('x'); e.name = 'ConditionalCheckFailedException'; throw e; }));
  assert.equal(await lost.putIfAbsent({ pk: 'a', sk: 'b' }), false);
  const broken = createDynamoRepo('T', fake(async () => { throw new Error('boom'); }));
  await assert.rejects(broken.putIfAbsent({ pk: 'a', sk: 'b' }), /boom/);
});

test('batch writes are chunked to 25 and unprocessed items are retried', async () => {
  let call = 0;
  const c = fake(async (cmd) => {
    call++;
    const reqs = cmd.input.RequestItems.T;
    return call === 1 ? { UnprocessedItems: { T: reqs.slice(0, 2) } } : {};
  });
  const repo = createDynamoRepo('T', c);
  await repo.putMany(Array.from({ length: 60 }, (_, i) => ({ pk: 'p', sk: `s${i}` })));
  const sizes = c.sent.map((s) => s.input.RequestItems.T.length);
  assert.deepEqual(sizes, [25, 2, 25, 10]);
});

test('query follows pagination', async () => {
  let n = 0;
  const c = fake(async () => (++n === 1 ? { Items: [{ sk: '1' }], LastEvaluatedKey: { pk: 'p', sk: '1' } } : { Items: [{ sk: '2' }] }));
  const items = await createDynamoRepo('T', c).query('p', 'MEMBER#');
  assert.deepEqual(items.map((i) => i.sk), ['1', '2']);
  assert.equal(c.sent[0].input.KeyConditionExpression, 'pk = :pk AND begins_with(sk, :p)');
});

test('transition can require attribute equality (compare-and-set), including "not set"', async () => {
  const c = fake();
  const repo = createDynamoRepo('T', c);
  await repo.transition('g', 'META', ['drawing'], 'drawn', {}, { lockedAt: '2026-01-01T00:00:00Z', other: null });
  const input = c.sent[0].input;
  assert.equal(input.ConditionExpression, '#s IN (:f0) AND #e0 = :e0 AND (attribute_not_exists(#e1) OR #e1 = :null)');
  assert.equal(input.ExpressionAttributeValues[':e0'], '2026-01-01T00:00:00Z');
  assert.equal(input.ExpressionAttributeNames['#e0'], 'lockedAt');
});

test('increment adds atomically, sets the expiry and returns the new count', async () => {
  const c = fake(async () => ({ Attributes: { count: 3 } }));
  const n = await createDynamoRepo('T', c).increment('THROTTLE#u', 'JOIN#1', 'count', 1234);
  assert.equal(n, 3);
  const input = c.sent[0].input;
  assert.equal(input.UpdateExpression, 'SET #t = :ttl ADD #c :one');
  assert.equal(input.ExpressionAttributeNames['#t'], 'ttl');
  assert.equal(input.ReturnValues, 'UPDATED_NEW');
});
