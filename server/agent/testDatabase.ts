import { randomUUID } from "node:crypto";
import { Pool } from "pg";

/** Test tools only. Never use ambient database settings or production bindings. */
export async function createTestDatabase(value: string): Promise<URL> {
  let url: URL;
  try { url = new URL(value); } catch {
    throw new Error("TEST_POSTGRES_URL must be a local PostgreSQL test URL.");
  }
  const keys = [...url.searchParams.keys()];
  const socket = url.searchParams.get("host");
  if (!["postgres:", "postgresql:"].includes(url.protocol)
    || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || !/^\/clawdstrike_test(?:_[a-z0-9_]+)?$/.test(url.pathname)
    || keys.some(key => !["host", "port", "sslmode"].includes(key))
    || new Set(keys).size !== keys.length
    || (socket !== null && !socket.startsWith("/"))) {
    throw new Error("TEST_POSTGRES_URL must target an isolated local clawdstrike_test database.");
  }
  const admin = new Pool({ connectionString: url.toString(), max: 1 });
  const database = "clawdstrike_test_" + randomUUID().replaceAll("-", "");
  try {
    await admin.query(`CREATE DATABASE ${database}`);
  } finally { await admin.end(); }
  url.pathname = "/" + database;
  return url;
}
