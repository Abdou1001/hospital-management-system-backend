import Redis from "ioredis";

const hasRedisConfiguration = Boolean(
    process.env.REDIS_URL || process.env.REDIS_HOST,
);
const redisOptions = {
    lazyConnect: !hasRedisConfiguration,
    maxRetriesPerRequest: 1,
};

const redis = process.env.REDIS_URL
    ? new Redis(process.env.REDIS_URL, redisOptions)
    : new Redis({
          host: process.env.REDIS_HOST || "127.0.0.1",
          port: Number(process.env.REDIS_PORT || 6379),
          ...redisOptions,
      });

redis.on("connect", () => {
    console.log("✅ Redis Connected");
});

redis.on("error", (err) => {
    console.error("❌ Redis Error:", err.message);
});

/**
 * Closes the Redis connection during a graceful server shutdown.
 *
 * @returns {Promise<void>}
 */
export const closeRedis = async () => {
    if (redis.status === "end" || redis.status === "wait") return;

    await redis.quit();
};

export {redis};
