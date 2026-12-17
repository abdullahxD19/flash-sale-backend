import { pool } from "../db.js";
import { orderExpiryQueue } from "../queue.js";
import { OutOfStockError, ProductNotFoundError } from "../errors.js";

export const RESERVATION_TTL_MS = 2 * 60 * 1000;

export interface ReserveInput {
    userId: string;
    productId: number;
    qty: number;
}

export async function reserveProduct({ userId, productId, qty }: ReserveInput) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const productResult = await client.query<{ stock: number }>(
            "SELECT stock FROM products WHERE id = $1 FOR UPDATE",
            [productId]
        );

        if (productResult.rowCount === 0) {
            throw new ProductNotFoundError(productId);
        }

        const { stock } = productResult.rows[0];
        if (stock < qty) {
            throw new OutOfStockError(productId);
        }

        await client.query(
            "UPDATE products SET stock = stock - $1, updated_at = now() WHERE id = $2",
            [qty, productId]
        );

        const ttlSeconds = Math.floor(RESERVATION_TTL_MS / 1000);
        const orderResult = await client.query(
            `INSERT INTO orders (user_id, product_id, qty, status, expires_at)
            VALUES ($1, $2, $3, 'RESERVED', NOW() + ($4 * interval '1 second'))
            RETURNING id, user_id, product_id, qty, status, expires_at, created_at`,
            [userId, productId, qty, ttlSeconds]
        );

        const order = orderResult.rows[0];
        await client.query("COMMIT");

        const orderId = Number(order.id);
        await orderExpiryQueue.add(
            "expire-order",
            { orderId },
            {
                delay: RESERVATION_TTL_MS,
                jobId: `expire-${orderId}`,
            }
        );

        return order;
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

export async function expireOrder(orderId: number): Promise<boolean> {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const orderResult = await client.query<{
            status: string;
            product_id: string;
            qty: number;
            is_expired: boolean;
        }>(
            `SELECT status, product_id, qty, (expires_at <= NOW()) AS is_expired
            FROM orders
            WHERE id = $1
            FOR UPDATE`,
            [orderId]
        );

        if (orderResult.rowCount === 0) {
        await client.query("COMMIT");
        return false;
        }

        const order = orderResult.rows[0];
        if (order.status !== "RESERVED" || !order.is_expired) {
            await client.query("COMMIT");
            return false;
        }

        await client.query("UPDATE orders SET status = 'EXPIRED' WHERE id = $1", [orderId]);
        await client.query(
            "UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2",
            [order.qty, Number(order.product_id)]
        );

        await client.query("COMMIT");
        return true;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}