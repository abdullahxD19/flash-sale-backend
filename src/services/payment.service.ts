import { pool } from "../db.js";
import { OrderNotFoundError } from "../errors.js";

export interface PaymentWebhookInput {
    eventId: string;
    orderId: number;
    status: "succeeded" | "failed";
}

export type PaymentWebhookResult =
    | { duplicate: true }
    | { duplicate: false; orderId: number; outcome: string };

export async function processPaymentWebhook({
    eventId,
    orderId,
    status,
}: PaymentWebhookInput): Promise<PaymentWebhookResult> {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const keyResult = await client.query<{ key: string }>(
            `INSERT INTO idempotency_keys (key, order_id, outcome)
            VALUES ($1, $2, 'PROCESSING')
            ON CONFLICT (key) DO NOTHING
            RETURNING key`,
            [eventId, orderId]
        );

        if (keyResult.rowCount === 0) {
        await client.query("COMMIT");
        return { duplicate: true };
        }

        const orderResult = await client.query<{ status: string; expires_at: Date }>(
            "SELECT status, expires_at FROM orders WHERE id = $1 FOR UPDATE",
            [orderId]
        );

        if (orderResult.rowCount === 0) {
            throw new OrderNotFoundError(orderId);
        }

        const order = orderResult.rows[0];
        const isExpired =
            order.status === "EXPIRED" ||
            (order.status === "RESERVED" && order.expires_at.getTime() <= Date.now());

        let outcome = "IGNORED";

        if (status === "succeeded") {
            if (order.status === "RESERVED" && !isExpired) {
                await client.query("UPDATE orders SET status = 'PAID' WHERE id = $1", [orderId]);
                outcome = "PAID";
            } else if (isExpired) {
                await client.query("UPDATE orders SET status = 'NEEDS_REFUND' WHERE id = $1", [orderId]);
                outcome = "NEEDS_REFUND";
            } else if (order.status === "PAID") {
                outcome = "ALREADY_PAID";
            }
        } else {
            outcome = "FAILED";
        }

        await client.query("UPDATE idempotency_keys SET outcome = $1 WHERE key = $2", [
            outcome,
            eventId,
        ]);

        await client.query("COMMIT");
        return { duplicate: false, orderId, outcome };
    } catch (err) {
        await client.query("ROLLBACK");
        if ((err as { code?: string })?.code === "23503") {
            throw new OrderNotFoundError(orderId);
        }
        throw err;
    } finally {
        client.release();
    }
}