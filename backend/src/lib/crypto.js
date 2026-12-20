// Envelope encryption for assignments.
//
// Each group gets its own 256-bit data key. The key is created by KMS (GenerateDataKey) and stored in the
// group's META item only in wrapped (KMS-encrypted) form. Each assignment's recipient id is sealed with
// AES-256-GCM using that key. The additional authenticated data binds a ciphertext to its group and giver, so
// someone who can write to the table cannot move a ciphertext to another giver without detection.
//
// Reading the table alone therefore reveals nothing: the wrapped key can only be unwrapped by KMS, and the KMS
// key policy (template.yaml) lets only the API Lambda's role do that.
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { KMSClient, GenerateDataKeyCommand, DecryptCommand } from '@aws-sdk/client-kms';

const ALG = 'aes-256-gcm';
const FORMAT = 1;

function makeSealer(key, groupId) {
  const aad = (giverId) => Buffer.from(`${groupId}|${giverId}`, 'utf8');
  return {
    seal(giverId, text) {
      const iv = randomBytes(12);
      const c = createCipheriv(ALG, key, iv);
      c.setAAD(aad(giverId));
      const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
      return Buffer.concat([Buffer.from([FORMAT]), iv, c.getAuthTag(), ct]).toString('base64');
    },
    unseal(giverId, blob) {
      const b = Buffer.from(String(blob), 'base64');
      if (b.length < 30 || b[0] !== FORMAT) throw new Error('Unreadable assignment');
      const d = createDecipheriv(ALG, key, b.subarray(1, 13));
      d.setAAD(aad(giverId));
      d.setAuthTag(b.subarray(13, 29));
      return Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
    },
  };
}

/** KMS-backed crypto for production. `client` is injectable for tests. */
export function createKmsCrypto({ keyId, client = new KMSClient({}), cacheMs = 5 * 60_000, now = Date.now } = {}) {
  if (!keyId) throw new Error('KMS_KEY_ID is not set');
  const cache = new Map(); // wrapped key -> { key, expires }
  return {
    async newGroupKey(groupId) {
      const out = await client.send(new GenerateDataKeyCommand({ KeyId: keyId, KeySpec: 'AES_256', EncryptionContext: { groupId } }));
      return { wrapped: Buffer.from(out.CiphertextBlob).toString('base64') };
    },
    async sealer(groupId, wrapped) {
      const cacheKey = `${groupId}|${wrapped}`;
      const hit = cache.get(cacheKey);
      if (hit && hit.expires > now()) return hit.sealer;
      const out = await client.send(new DecryptCommand({ KeyId: keyId, CiphertextBlob: Buffer.from(wrapped, 'base64'), EncryptionContext: { groupId } }));
      const sealer = makeSealer(Buffer.from(out.Plaintext), groupId);
      if (cache.size > 500) cache.clear();
      cache.set(cacheKey, { sealer, expires: now() + cacheMs });
      return sealer;
    },
  };
}

/** Local stand-in with the same interface, for tests and the dev server. Not a security boundary. */
export function createLocalCrypto(masterKey = randomBytes(32)) {
  return {
    async newGroupKey(groupId) {
      const dataKey = randomBytes(32);
      const wrapped = makeSealer(masterKey, `wrap|${groupId}`).seal('key', dataKey.toString('base64'));
      return { wrapped };
    },
    async sealer(groupId, wrapped) {
      const dataKey = Buffer.from(makeSealer(masterKey, `wrap|${groupId}`).unseal('key', wrapped), 'base64');
      return makeSealer(dataKey, groupId);
    },
  };
}
