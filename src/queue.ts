import { Queue } from "bullmq";
import { Redis } from "ioredis";

const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

export function createRedisConnection() {
    return new Redis(redisUrl, {
        maxRetriesPerRequest: null,
    });
}

export interface ExpireOrderJobData {
    orderId: number;
}

export const orderExpiryQueue = new Queue<ExpireOrderJobData>("order-expiry", {
    connection: createRedisConnection(),
});

export const redis = createRedisConnection();

