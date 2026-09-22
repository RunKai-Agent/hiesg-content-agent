import pg from "pg";

const POOL = new pg.Pool({
  host: process.env.PG_HOST || "localhost",
  port: process.env.PG_PORT || 5432,
  database: process.env.PG_DATABASE || "hiesg",
  user: process.env.PG_USER || "hiesg",
  password: process.env.PG_PASSWORD || "",
  // 2GB Demo host: keep the connection footprint bounded.
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

POOL.on("error", (err) => {
  console.error("[DB Pool Error]", err.message);
});

export default POOL;
