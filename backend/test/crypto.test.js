import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createLocalCrypto, createKmsCrypto } from '../src/lib/crypto.js';
import { createCognitoIdentity } from '../src/lib/identity.js';

test('local crypto round-trips and uses a fresh IV each time', async () => {
  const c = createLocalCrypto();
  const { wrapped } = await c.newGroupKey('g1');
  const s = await c.sealer('g1', wrapped);
  const a = s.seal('giver1', 'recipient-42');
  const b = s.seal('giver1', 'recipient-42');
  assert.notEqual(a, b);
  assert.equal(s.unseal('giver1', a), 'recipient-42');
  assert.ok(!Buffer.from(a, 'base64').toString('utf8').includes('recipient-42'));
});

test('a ciphertext cannot be moved to another giver or group', async () => {
  const c = createLocalCrypto();
  const { wrapped } = await c.newGroupKey('g1');
  const s = await c.sealer('g1', wrapped);
  const blob = s.seal('giver1', 'r');
  assert.throws(() => s.unseal('giver2', blob));
  const other = await c.newGroupKey('g2');
  const s2 = await c.sealer('g2', other.wrapped);
  assert.throws(() => s2.unseal('giver1', blob));
});

test('tampering and garbage are rejected', async () => {
  const c = createLocalCrypto();
  const s = await c.sealer('g1', (await c.newGroupKey('g1')).wrapped);
  const raw = Buffer.from(s.seal('x', 'secret'), 'base64');
  raw[raw.length - 1] ^= 1;
  assert.throws(() => s.unseal('x', raw.toString('base64')));
  assert.throws(() => s.unseal('x', 'AAAA'));
});

test('a different master key cannot unwrap the data key', async () => {
  const a = createLocalCrypto(); const b = createLocalCrypto();
  const { wrapped } = await a.newGroupKey('g1');
  await assert.rejects(b.sealer('g1', wrapped));
  await assert.rejects(a.sealer('other-group', wrapped));
});

function fakeKms() {
  const calls = [];
  const keys = new Map();
  return {
    calls,
    async send(cmd) {
      const name = cmd.constructor.name;
      calls.push({ name, input: cmd.input });
      if (name === 'GenerateDataKeyCommand') {
        const Plaintext = randomBytes(32); const CiphertextBlob = randomBytes(48);
        keys.set(CiphertextBlob.toString('base64'), { Plaintext, ctx: cmd.input.EncryptionContext.groupId });
        return { Plaintext, CiphertextBlob };
      }
      if (name === 'DecryptCommand') {
        const k = keys.get(Buffer.from(cmd.input.CiphertextBlob).toString('base64'));
        if (!k || k.ctx !== cmd.input.EncryptionContext.groupId) throw Object.assign(new Error('bad context'), { name: 'InvalidCiphertextException' });
        return { Plaintext: k.Plaintext };
      }
      throw new Error(`unexpected ${name}`);
    },
  };
}

test('KMS crypto: asks KMS for an AES-256 key bound to the group, caches the unwrapped key', async () => {
  const kms = fakeKms(); let t = 0;
  const c = createKmsCrypto({ keyId: 'key-1', client: kms, now: () => t, cacheMs: 1000 });
  const { wrapped } = await c.newGroupKey('g1');
  assert.equal(kms.calls[0].input.KeySpec, 'AES_256');
  assert.deepEqual(kms.calls[0].input.EncryptionContext, { groupId: 'g1' });
  const s1 = await c.sealer('g1', wrapped);
  const s2 = await c.sealer('g1', wrapped);
  assert.equal(s1, s2);
  assert.equal(kms.calls.filter((x) => x.name === 'DecryptCommand').length, 1);
  assert.equal(s2.unseal('u', s1.seal('u', 'hello')), 'hello');
  t = 2000;
  await c.sealer('g1', wrapped);
  assert.equal(kms.calls.filter((x) => x.name === 'DecryptCommand').length, 2);
  assert.equal(kms.calls.find((x) => x.name === 'DecryptCommand').input.KeyId, 'key-1');
});

test('KMS crypto refuses a wrapped key presented for another group', async () => {
  const c = createKmsCrypto({ keyId: 'k', client: fakeKms() });
  const { wrapped } = await c.newGroupKey('g1');
  await assert.rejects(c.sealer('g2', wrapped), /bad context/);
});

test('KMS crypto and identity require configuration', () => {
  assert.throws(() => createKmsCrypto({ keyId: '' }), /KMS_KEY_ID/);
  assert.throws(() => createCognitoIdentity({ userPoolId: '' }), /USER_POOL_ID/);
});

test('identity ignores an already-deleted user and surfaces other errors', async () => {
  const gone = createCognitoIdentity({ userPoolId: 'p', client: { send: async () => { throw Object.assign(new Error('x'), { name: 'UserNotFoundException' }); } } });
  await gone.deleteUser('u');
  const sent = [];
  const ok = createCognitoIdentity({ userPoolId: 'p', client: { send: async (c) => { sent.push(c.input); } } });
  await ok.deleteUser('abc');
  assert.deepEqual(sent[0], { UserPoolId: 'p', Username: 'abc' });
  const bad = createCognitoIdentity({ userPoolId: 'p', client: { send: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' }); } } });
  await assert.rejects(bad.deleteUser('u'), /denied/);
});
