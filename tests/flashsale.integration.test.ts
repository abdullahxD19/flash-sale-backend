import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { app } from "../src/app.js";
import { pool } from "../src/db.js";
import { orderExpiryQueue, redis } from "../src/queue.js";
import { expireOrder } from "../src/services/reservation.service.js";


let server: Server;
let baseUrl: string;

before(async () => {
    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if(!addr || typeof addr === "string"){
        throw new Error("Failed to bind test server");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(async () => {
    await pool.query("TRUNCATE idempotency_keys, orders, products RESTART IDENTITY CASCADE");
    await pool.query("INSERT INTO products (name, stock) VALUES ('Flash item', 3)");

    const keys = await redis.keys("rl:reserve:*");
    if (keys.length > 0){
        await redis.del(...keys);
    }
});

after(async () => {
    await new Promise<void>((resolve, reject) => {
        server.close((err) => ((err) ? reject(err) : resolve()));
    });
    await orderExpiryQueue.close();
    await redis.quit();
    await pool.end();
});

describe("Flash Sale Integration", () => {
    it("1. prevents overselling under 10 concurrent reservations for 3 items", async () => {
        const requests = Array.from({length: 10}, (_, i) => fetch(`${baseUrl}/reservations`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-user-id": `concurrent-user-${i}`,
            },
            body: JSON.stringify({ productId: 1, qty: 1 }),
        }))

        const responses = await Promise.all(requests);
        const statuses = responses.map((r) => r.status);

        const createdCount = statuses.filter((s) => s === 201).length;
        const conflictCount = statuses.filter((s) => s === 409).length;

        assert.equal(createdCount, 3);
        assert.equal(conflictCount, 7);

        const stockRes = await pool.query<{stock: number}>("SELECT stock FROM products WHERE id = 1");
        assert.equal(stockRes.rows[0].stock, 0);
    });

    it("2. processes duplicate payment webhook idempotently", async () => {
        const reserveRes = await fetch(`${baseUrl}/reservations`, {
            method: "POST",
            headers:{
                "Content-Type": "application/json",
                "x-user-id": "buyer-1",
            },
            body: JSON.stringify({ productId: 1, qty: 1 }),
        });
        assert.equal(reserveRes.status, 201);
        const order = (await reserveRes.json()) as {id: string}
        const orderId = Number(order.id);

        const payload = JSON.stringify({
            eventId: "evt_unique_100",
            orderId,
            status: "succeeded",
        });

        const first = await fetch(`${baseUrl}/webhooks/payment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
        });

        assert.equal(first.status, 200);
        const firstBody = (await first.json()) as {outcome: string};
        assert.equal(firstBody.outcome, "PAID");

        const second = await fetch(`${baseUrl}/webhooks/payment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
        });

        assert.equal(second.status, 200);
        const secondBody = (await second.json()) as { duplicate: boolean };
        assert.equal(secondBody.duplicate, true);

        const orderRow = await pool.query<{ status: string }>(
            "SELECT status FROM orders WHERE id = $1",
            [orderId]
        );
        assert.equal(orderRow.rows[0].status, "PAID");
    });

    it("3. expires unconfirmed reservation and restores stock", async () => {
        const reserveRes = await fetch(`${baseUrl}/reservations`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-user-id": "slow-buyer",
            },
            body: JSON.stringify({ productId: 1, qty: 2 }),
        })
        assert.equal(reserveRes.status, 201);
        const order = (await reserveRes.json()) as {id: string};
        const orderId = Number(order.id);

        await pool.query(
            "UPDATE orders SET expires_at = NOW() - interval '1 second' WHERE id = $1",
            [orderId]
        );

        const didExpire = await expireOrder(orderId);
        assert.equal(didExpire, true);

        const orderRow = await pool.query<{status: string}>(
            "SELECT status FROM orders WHERE id = $1",
            [orderId]
        );

        const stockRow = await pool.query<{stock: number}>(
            "SELECT stock FROM products WHERE id = 1",
        );

        assert.equal(orderRow.rows[0].status, "EXPIRED");
        assert.equal(stockRow.rows[0].stock, 3);
    });

    it("4. rate limits excessive reservation attempts with 429", async () => {
        const statuses: number[] = [];

        for(let i = 0; i < 6; i++){
            const res = await fetch(`${baseUrl}/reservations`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-user-id": "burst-user",
                },
                body: JSON.stringify({ productId: 1, qty: 1 }),
            });
            statuses.push(res.status)
        }
        assert.deepEqual(statuses.slice(0,5), [201, 201, 201, 409, 409]);
        assert.equal(statuses[5], 429);
    });
});