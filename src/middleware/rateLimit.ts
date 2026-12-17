import type { Request, Response, NextFunction } from "express";
import { redis } from "../queue.js";

export function rateLimitReservations(limit = 5, windowSeconds = 10) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const userId = req.header("x-user-id")?.trim();
        if (!userId) {
            next();
            return;
        }

        const windowBucket = Math.floor(Date.now() / (windowSeconds * 1000));
        const key = `rl:reserve:${userId}:${windowBucket}`;

        try {
            const count = await redis.incr(key);
            await redis.expire(key, windowSeconds, "NX");

            if (count > limit) {
                res.setHeader("Retry-After", String(windowSeconds));
                res.status(429).json({ error: "Too many reservation requests" });
                return;
            }
        } catch (err) {
            console.error("Rate limiter Redis error (failing open):", err);
        }

        next();
    };
}