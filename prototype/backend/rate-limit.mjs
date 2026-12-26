import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { metrics } from './metrics.mjs';

function clientNetwork(ip, family = isIP(ip)) {
  if (family !== 6) return ip;
  if (ip.length > 7 && ip.slice(0, 7).toLowerCase() === '::ffff:' && isIP(ip.slice(7)) === 4) {
    return ip.slice(7);
  }
  const [left, right] = new URL('http://[' + ip.split('%')[0] + ']/').hostname
    .slice(1, -1)
    .split('::');
  const head = left ? left.split(':') : [],
    tail = right ? right.split(':') : [];
  const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  // IPv4-mapped (::ffff:a.b.c.d) is one IPv4 client, not a shared /64.
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    const hi = parseInt(groups[6], 16),
      lo = parseInt(groups[7], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return groups.slice(0, 4).join(':');
}

// Stop before creating a cookie bucket once a network is flooding.
const increment = `
 local function hit(key)
   local n=redis.call('incr',key)
   if n==1 then redis.call('expire',key,60) end
   return n
 end
 if hit(KEYS[1])>tonumber(ARGV[1]) then return 1 end
 if hit(KEYS[2])>tonumber(ARGV[2]) then return 2 end
 return 0`;

function counter(cap) {
  const buckets = new Map();
  return (key, now, limit) => {
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= now) {
      // Fixed windows expire in insertion order.
      for (const [id, entry] of buckets) {
        if (entry.until > now) break;
        buckets.delete(id);
      }
      if (buckets.size >= cap) return true;
      bucket = { count: 0, until: now + 60000 };
      buckets.set(key, bucket);
    }
    return ++bucket.count > limit;
  };
}

export function createRateLimit(redis, bucketCap, fail) {
  const flood = counter(bucketCap), scoped = counter(bucketCap);
  const authLimit = Number(process.env.RATE_LIMIT_AUTH || 30);
  const apiLimit = Number(process.env.RATE_LIMIT_API || 240);
  const floodLimit = Number(process.env.RATE_LIMIT_FLOOD || 3000);
  if (![authLimit, apiLimit, floodLimit].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('Invalid rate limit');
  function refuse(scope) {
    metrics.rateLimited.inc({scope});
    fail(429, 'Too many requests. Try again shortly.', 'RATE_LIMITED');
  }
  const trustProxy = /^(1|true)$/.test(process.env.TRUST_PROXY);
  return async function rateLimit(req, route, now, token) {
    const forwarded = trustProxy
      ? (req.headers['x-real-ip'] ?? req.headers['x-forwarded-for']?.split(',').at(-1))?.trim()
      : undefined;
    const forwardedFamily = forwarded ? isIP(forwarded) : 0;
    const ip = forwardedFamily ? forwarded : req.socket.remoteAddress;
    const family = forwardedFamily || isIP(ip);
    if (!family) refuse('network');
    const safeAuthRead =
      ['GET', 'HEAD'].includes(req.method) &&
      (route === '/api/auth/me' || route === '/api/auth/mfa/status');
    const auth = route.startsWith('/api/auth/') && !safeAuthRead;
    const network = createHash('sha256').update(clientNetwork(ip, family)).digest('hex');
    const scope = auth ? 'auth' : token ? 'session' : 'network';
    const id = scope === 'session' ? createHash('sha256').update(token).digest('hex') : network;
    const key = 'pb:limit:' + scope + ':' + id;
    const limit = auth ? authLimit : apiLimit;
    // One exact round trip. Batching would let a rotating cookie burst past the shared flood cap.
    let result;
    if (redis?.ok()) {
      try {
        result = await redis.client.eval(increment, 2, 'pb:limit:flood:' + network, key, floodLimit, limit);
      } catch {}
    }
    if (result == null)
      result = flood(network, now, floodLimit) ? 1 : scoped(key, now, limit) ? 2 : 0;
    if (result) refuse(result === 1 ? 'flood' : scope);
  };
}
