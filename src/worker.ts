import { Worker } from "bullmq";
import { createRedisConnection, type ExpireOrderJobData } from "./queue.js";
import { expireOrder } from "./services/reservation.service.js";

const worker = new Worker<ExpireOrderJobData>(
    "order-expiry",
    async (job) => {
        const { orderId } = job.data;
        const expired = await expireOrder(orderId);
        if (expired) {
            console.log(`Expired order ${orderId}`);
        }
    },
    { connection: createRedisConnection() }
);

worker.on("failed", (job, err) => {
    console.error(`Job ${job?.id} failed:`, err);
});

worker.on("error", (err) => {
    console.error("Worker error:", err);
});

console.log("Order expiry worker listening...");