import { availability, summarize } from './log.mjs';
import Redis from 'ioredis';

// Redis is optional and never the source of truth. Without REDIS_URL, or while it is down, the app
// keeps working from memory and Postgres; callers must treat every failure here as "no answer".
//
// createRedis(url) -> null when no url is given, otherwise:
//   client        commands fail at once while disconnected, and after 250 ms when Redis hangs
//   ok()          is the command connection usable right now?
//   subscriber()  a separate connection for pub/sub; it resubscribes by itself after an outage
//   queue()       a connection for BullMQ, whose blocking reads must be allowed to wait
//   close()       closes every connection opened here
export const PREFIX = 'pb:';

export function createRedis(url = process.env.REDIS_URL, { commandTimeout = 250 } = {}) {
  if (!url) return null;
  const open = new Set();
  const report = availability('redis');
  const connect = (options) => {
    const connection = new Redis(url, {
      connectTimeout: 2000,
      retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
      ...options,
    });
    connection.on('error', (error) => {
      if (connection === client) report(false, error);
      else if (client.status === 'ready') summarize('redis.connection_failed', { error });
    });
    open.add(connection);
    return connection;
  };
  const client = connect({ commandTimeout, enableOfflineQueue: false, maxRetriesPerRequest: 0 });
  client.on('ready', () => report(true));
  client.on('close', () => { if (open.size) report(false); });
  return {
    client, report,
    ok: () => client.status === 'ready',
    subscriber: () => connect({ maxRetriesPerRequest: null }),
    queue: () => connect({ maxRetriesPerRequest: null }),
    close: () => {
      for (const connection of open) connection.disconnect();
      open.clear();
    },
  };
}
