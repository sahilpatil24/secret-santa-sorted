import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, QueryCommand, BatchWriteCommand, UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createDynamoRepo(tableName = process.env.TABLE_NAME, client) {
  const doc = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

  async function batch(requests) {
    for (const part of chunk(requests, 25)) {
      let pending = part;
      for (let attempt = 0; pending.length && attempt < 6; attempt++) {
        const out = await doc.send(new BatchWriteCommand({ RequestItems: { [tableName]: pending } }));
        pending = out.UnprocessedItems?.[tableName] ?? [];
        if (pending.length) await sleep(50 * 2 ** attempt);
      }
      if (pending.length) throw new Error('DynamoDB batch write did not complete');
    }
  }

  return {
    async get(pk, sk) {
      const out = await doc.send(new GetCommand({ TableName: tableName, Key: { pk, sk } }));
      return out.Item ?? null;
    },
    async put(item) {
      await doc.send(new PutCommand({ TableName: tableName, Item: item }));
    },
    async putIfAbsent(item) {
      try {
        await doc.send(new PutCommand({ TableName: tableName, Item: item, ConditionExpression: 'attribute_not_exists(pk)' }));
        return true;
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') return false;
        throw e;
      }
    },
    async putMany(items) {
      await batch(items.map((Item) => ({ PutRequest: { Item } })));
    },
    async delete(pk, sk) {
      await doc.send(new DeleteCommand({ TableName: tableName, Key: { pk, sk } }));
    },
    async deleteMany(keys) {
      await batch(keys.map(({ pk, sk }) => ({ DeleteRequest: { Key: { pk, sk } } })));
    },
    async query(pk, skPrefix = '') {
      const items = [];
      let ExclusiveStartKey;
      do {
        const out = await doc.send(new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: skPrefix ? 'pk = :pk AND begins_with(sk, :p)' : 'pk = :pk',
          ExpressionAttributeValues: skPrefix ? { ':pk': pk, ':p': skPrefix } : { ':pk': pk },
          ExclusiveStartKey,
        }));
        items.push(...(out.Items ?? []));
        ExclusiveStartKey = out.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return items;
    },
    async transition(pk, sk, fromStatuses, to, patch = {}, expect = {}) {
      const names = { '#s': 'status' };
      const values = { ':to': to };
      const sets = ['#s = :to'];
      Object.entries(patch).forEach(([key, val], i) => {
        names[`#p${i}`] = key;
        values[`:p${i}`] = val;
        sets.push(`#p${i} = :p${i}`);
      });
      fromStatuses.forEach((s, i) => { values[`:f${i}`] = s; });
      const conditions = [`#s IN (${fromStatuses.map((_, i) => `:f${i}`).join(', ')})`];
      Object.entries(expect).forEach(([key, val], i) => {
        names[`#e${i}`] = key;
        if (val == null) {
          conditions.push(`(attribute_not_exists(#e${i}) OR #e${i} = :null)`);
          values[':null'] = null;
        } else {
          conditions.push(`#e${i} = :e${i}`);
          values[`:e${i}`] = val;
        }
      });
      try {
        await doc.send(new UpdateCommand({
          TableName: tableName,
          Key: { pk, sk },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: conditions.join(' AND '),
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }));
        return true;
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') return false;
        throw e;
      }
    },
    async increment(pk, sk, field, ttl) {
      const names = { '#c': field };
      const values = { ':one': 1 };
      let update = 'ADD #c :one';
      if (ttl) { names['#t'] = 'ttl'; values[':ttl'] = ttl; update = 'SET #t = :ttl ADD #c :one'; }
      const out = await doc.send(new UpdateCommand({
        TableName: tableName, Key: { pk, sk }, UpdateExpression: update,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values, ReturnValues: 'UPDATED_NEW',
      }));
      return out.Attributes[field];
    },
  };
}
