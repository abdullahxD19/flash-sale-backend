import { pool } from "./db.js";

const TOTAL = 50;

const requests = Array.from({ length: TOTAL }, async (_, i) => {
    const startedAt = performance.now();
    const res = await fetch("http://127.0.0.1:3000/reservations", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "x-user-id": `user-${i + 1}`,
        },
        body: JSON.stringify({ productId: 1, qty: 1 }),
    });

    return {
        status: res.status,
        ms: Math.round(performance.now() - startedAt),
    };
});

const results = await Promise.all(requests);

const byStatus: Record<number, number> = {};
for (const r of results) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
}

const times = results.map((r) => r.ms).sort((a, b) => a - b);
const p50 = times[Math.floor(times.length * 0.5)];
const p95 = times[Math.floor(times.length * 0.95)];
const max = times[times.length - 1];

const product = await pool.query("SELECT stock FROM products WHERE id = 1");
const orders = await pool.query("SELECT COUNT(*)::int AS count FROM orders");

console.log({ byStatus, p50, p95, max });
console.log({ finalStock: product.rows[0].stock, ordersCount: orders.rows[0].count });

await pool.end();