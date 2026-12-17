import { Pool } from "pg";

export const pool = new Pool({
    connectionString:
        process.env.DATABASE_URL ??
        "postgres://app:app@127.0.0.1:5433/flashsale",
    max: 10,
});