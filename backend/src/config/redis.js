// src/config/redis.js
const { Redis } = require('ioredis');
const logger = require('../utils/logger');
const { withTimeout } = require('../utils/withTimeout');

const HEALTH_CHECK_TIMEOUT_MS = 2000;

// Get Redis URL and extract hostname for SNI
const REDIS_URL = process.env.REDIS_URL;
let redisHostname = null;
let useTLS = false;

if (REDIS_URL) {
  try {
    // Parse the URL to get hostname
    const url = new URL(REDIS_URL);
    redisHostname = url.hostname;
    useTLS = url.protocol === 'rediss:'; // only TLS if scheme says so
  } catch (e) {
    logger.error('Failed to parse REDIS_URL', { error: e.message });
  }
}

const redisOptions = {
  maxRetriesPerRequest: null, // Required for BullMQ
  enableReadyCheck: false,

  // ✅ FIX: TLS configuration based on protocol
  ...(useTLS && {
    tls: {
      servername: redisHostname || undefined,
      rejectUnauthorized: process.env.NODE_ENV === 'production',
    },
  }),

  retryStrategy(times) {
    const delay = Math.min(times * 100, 3000);
    return delay;
  },
};

let redis;

function getRedis() {
  if (!redis) {
    // Check if REDIS_URL exists
    if (!process.env.REDIS_URL) {
      logger.error('REDIS_URL environment variable is not set');
      throw new Error('REDIS_URL is required');
    }

    logger.info('Connecting to Redis', { 
      host: redisHostname,
      tlsEnabled: useTLS 
    });

    redis = new Redis(process.env.REDIS_URL, redisOptions);
    
    redis.on('error', (err) => {
      logger.error('Redis error', { error: err.message, stack: err.stack });
    });
    
    redis.on('connect', () => {
      logger.info('Redis connected successfully');
    });
    
    redis.on('ready', () => {
      logger.info('Redis ready');
    });
    
    redis.on('close', () => {
      logger.warn('Redis connection closed');
    });
    
    redis.on('reconnecting', () => {
      logger.warn('Redis reconnecting...');
    });
  }
  return redis;
}

async function checkConnection() {
  try {
    const r = getRedis();
    // Bounded: with the offline queue on, ping() waits for the connection to come back,
    // which made /health hang exactly when it was needed.
    await withTimeout(r.ping(), HEALTH_CHECK_TIMEOUT_MS, 'redis ping');
    return true;
  } catch (error) {
    logger.error('Redis connection check failed', { error: error.message });
    return false;
  }
}

// Graceful shutdown
async function disconnectRedis() {
  if (redis) {
    try {
      await redis.quit();
      logger.info('Redis disconnected gracefully');
    } catch (error) {
      logger.error('Error disconnecting Redis', { error: error.message });
    }
  }
}

module.exports = { getRedis, checkConnection, disconnectRedis };
