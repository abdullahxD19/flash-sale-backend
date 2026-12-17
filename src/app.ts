import express from "express";
import { z } from "zod";
import { OrderNotFoundError, OutOfStockError, ProductNotFoundError } from "./errors.js";
import { reserveProduct } from "./services/reservation.service.js";
import { processPaymentWebhook } from "./services/payment.service.js";
import { rateLimitReservations } from "./middleware/rateLimit.js";

export const app = express();
app.use(express.json());

const reserveBodySchema = z.object({
    productId: z.coerce.number().int().positive(),
    qty: z.number().int().positive(),
});

const paymentWebhookSchema = z.object({
    eventId: z.string().trim().min(1),
    orderId: z.coerce.number().int().positive(),
    status: z.enum(["succeeded", "failed"]),
});

app.post("/webhooks/payment", async (req, res) => {
    const parsed = paymentWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: "Invalid webhook payload" });
        return;
    }

    try {
        const result = await processPaymentWebhook(parsed.data);
        if (result.duplicate) {
            res.status(200).json({ duplicate: true });
            return;
        }
        res.status(200).json({ orderId: result.orderId, outcome: result.outcome });
    } catch (err) {
        if (err instanceof OrderNotFoundError) {
            res.status(404).json({ error: "Order not found" });
            return;
        }
        console.error(err);
        res.status(500).json({ error: "Internal server error" });
    }
});

app.post("/reservations", rateLimitReservations(5, 10), async (req, res) => {
    const userId = req.header("x-user-id")?.trim();
    if (!userId) {
        res.status(400).json({ error: "Missing x-user-id header" });
        return;
    }

    const parsed = reserveBodySchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: "Invalid request body" });
        return;
    }

    try {
        const order = await reserveProduct({
            userId,
            productId: parsed.data.productId,
            qty: parsed.data.qty,
        });
        res.status(201).json(order);
    } catch (err) {
        if (err instanceof ProductNotFoundError) {
            res.status(404).json({ error: "Product not found" });
            return;
        }
        if (err instanceof OutOfStockError) {
            res.status(409).json({ error: "Insufficient stock" });
            return;
        }
        console.error(err);
        res.status(500).json({ error: "Internal server error" });
    }
});