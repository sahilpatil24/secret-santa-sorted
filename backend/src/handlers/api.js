import { createService } from '../lib/service.js';
import { createDynamoRepo } from '../lib/repo-dynamo.js';
import { handleRequest } from '../lib/router.js';

// Created once per container so warm invocations reuse the connection.
const service = createService({ repo: createDynamoRepo() });

export async function handler(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims ?? {};
  const user = claims.sub
    ? { id: claims.sub, name: claims.name || (claims.email ? String(claims.email).split('@')[0] : 'Friend') }
    : null;
  const body = event.isBase64Encoded && event.body ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  const res = await handleRequest(service, { method: event.requestContext.http.method, path: event.rawPath, body, user });
  return {
    statusCode: res.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(res.body),
  };
}
