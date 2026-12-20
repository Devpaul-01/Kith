// One hash per workspace/window. All changes are atomic within Redis.
// Pending reservations remain charged until a known outcome replaces them.
const RESERVE_SCRIPT = `
local function integer(n) return n and n >= 0 and n <= 9007199254740991.0 and n == math.floor(n) end
local function text(n) return string.format('%.0f', n) end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000.0 + math.floor(tonumber(clock[2]) / 1000.0)
local start_at = tonumber(ARGV[1])
local reset_at = tonumber(ARGV[2])
local requested_limit = tonumber(ARGV[3])
local amount = tonumber(ARGV[4])
local field = 'r:' .. ARGV[5]
local expires_at = tonumber(ARGV[6])
-- One member's share of the allowance (0 disables the cap). Counted in the same hash,
-- so the workspace check and the member check succeed or fail together.
local member_field = 'm:' .. ARGV[7]
local member_limit = tonumber(ARGV[8])
-- Admission: the first reservation of a turn also needs this much left (0 skips the check).
local min_remaining = tonumber(ARGV[9]) or 0
if now < start_at or now >= reset_at then return {'stale', text(now)} end

local raw = redis.call('HMGET', KEYS[1], 'used', 'limit', 'blocked')
local used = 0
local limit = requested_limit
if raw[1] then used = tonumber(raw[1]) end
if raw[2] then limit = tonumber(raw[2]) end
if not integer(used) or not integer(limit) or limit < 1 then return {'invalid'} end
if raw[3] and raw[3] ~= '1' then return {'invalid'} end
if (raw[1] and not raw[2]) or (raw[2] and not raw[1]) then return {'invalid'} end
-- A rolling deployment cannot raise the active window's stored allowance.
limit = math.min(limit, requested_limit)
redis.call('HSET', KEYS[1], 'used', text(used), 'limit', text(limit))
redis.call('PEXPIREAT', KEYS[1], expires_at)
if raw[3] then return {'blocked'} end

local previous = redis.call('HGET', KEYS[1], field)
if previous then
  local pending = tonumber(string.match(previous, '^p:(%d+)$'))
  if pending then
    if pending ~= amount then return {'invalid'} end
    return {'reserved', text(used), text(limit)}
  end
  if string.match(previous, '^s:%d+$') then return {'settled'} end
  return {'invalid'}
end
if amount > limit then return {'too_large'} end
if used >= limit or used + amount > limit or limit - used < min_remaining then return {'exhausted'} end
local member_used = tonumber(redis.call('HGET', KEYS[1], member_field) or '0')
if not integer(member_used) or not integer(member_limit) then return {'invalid'} end
if member_limit > 0 then
  if amount > member_limit then return {'too_large'} end
  if member_used + amount > member_limit or member_limit - member_used < min_remaining then return {'member_exhausted'} end
end
redis.call('HSET', KEYS[1], 'used', text(used + amount), field, 'p:' .. text(amount),
  member_field, text(member_used + amount), 'o:' .. ARGV[5], ARGV[7])
return {'reserved', text(used + amount), text(limit)}
`;

const SETTLE_SCRIPT = `
local function integer(n) return n and n >= 0 and n <= 9007199254740991.0 and n == math.floor(n) end
local function text(n) return string.format('%.0f', n) end
local field = 'r:' .. ARGV[1]
local previous = redis.call('HGET', KEYS[1], field)
if not previous then return {'missing'} end
local used = tonumber(redis.call('HGET', KEYS[1], 'used'))
if not integer(used) then return {'invalid'} end
local settled = tonumber(string.match(previous, '^s:(%d+)$'))
if settled then
  if not integer(settled) then return {'invalid'} end
  return {'settled', text(used), text(settled), '0'}
end
local pending = tonumber(string.match(previous, '^p:(%d+)$'))
if not integer(pending) or used < pending then return {'invalid'} end
-- Unknown usage keeps its reservation; later known usage may reconcile it.
if ARGV[2] == '' then return {'held', text(used), text(pending), '0'} end
local actual = tonumber(ARGV[2])
if not integer(actual) then return {'invalid'} end
local next_used = used - pending + actual
if not integer(next_used) then
  redis.call('HSET', KEYS[1], 'blocked', '1')
  return {'blocked'}
end
redis.call('HSET', KEYS[1], 'used', text(next_used), field, 's:' .. text(actual))
-- Reservations made before member shares existed have no owner and are left alone.
local owner = redis.call('HGET', KEYS[1], 'o:' .. ARGV[1])
if owner then
  local member_used = tonumber(redis.call('HGET', KEYS[1], 'm:' .. owner) or '0') or 0
  local next_member = member_used - pending + actual
  if next_member < 0 then next_member = 0 end
  redis.call('HSET', KEYS[1], 'm:' .. owner, text(next_member))
end
return {'settled', text(next_used), text(actual), '1'}
`;

// Read-only views, so a reply can show usage without reserving anything.
// One member's view: used, limit and that member's counter.
const STATUS_SELF_SCRIPT = `
return {
  redis.call('HGET', KEYS[1], 'used') or '0',
  redis.call('HGET', KEYS[1], 'limit') or '0',
  redis.call('HGET', KEYS[1], 'm:' .. ARGV[1]) or '0'
}
`;
// Everyone's counters, for an admin. The hash holds two small fields per model call, so this stays small.
const STATUS_ALL_SCRIPT = `return redis.call('HGETALL', KEYS[1])`;

// Process-wide ceiling, one hash per UTC day: 'used' holds settled-or-estimated tokens for the
// day and 'm:<minute>' the tokens admitted in that minute. 0 disables a ceiling.
// ARGV: day limit, minute limit, amount (negative to give tokens back), expiry, mode.
const GLOBAL_SCRIPT = `
local function text(n) return string.format('%.0f', n) end
local clock = redis.call('TIME')
local minute_field = 'm:' .. text(math.floor(tonumber(clock[1]) / 60))
local day_limit = tonumber(ARGV[1])
local minute_limit = tonumber(ARGV[2])
local amount = tonumber(ARGV[3])
local expires_at = tonumber(ARGV[4])
local day_used = tonumber(redis.call('HGET', KEYS[1], 'used') or '0') or 0
local minute_used = tonumber(redis.call('HGET', KEYS[1], minute_field) or '0') or 0
if ARGV[5] == 'reserve' then
  if day_limit > 0 and day_used + amount > day_limit then return {'day_capacity'} end
  if minute_limit > 0 and minute_used + amount > minute_limit then return {'minute_capacity'} end
  redis.call('HSET', KEYS[1], 'used', text(day_used + amount), minute_field, text(minute_used + amount))
else
  local next_day = day_used + amount
  if next_day < 0 then next_day = 0 end
  redis.call('HSET', KEYS[1], 'used', text(next_day))
end
redis.call('PEXPIREAT', KEYS[1], expires_at)
return {'ok'}
`;

module.exports = { RESERVE_SCRIPT, SETTLE_SCRIPT, STATUS_SELF_SCRIPT, STATUS_ALL_SCRIPT, GLOBAL_SCRIPT };
