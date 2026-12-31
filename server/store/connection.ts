import {
  type PoolConfig,
  Pool,
} from "pg";
import {
  attachDatabasePool,
} from "@vercel/functions";

type PoolKind = "read" | "write";

const SHARED_CHAMPION_WRITE_CONNECTION_ENV_KEYS = [
  "POSTGRES_WRITE_URL",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "DATABASE_URL",
  "NEON_DATABASE_URL",
] as const;

const SHARED_CHAMPION_READ_CONNECTION_ENV_KEYS = [
  "POSTGRES_READ_URL",
  "POSTGRES_WRITE_URL",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "DATABASE_URL",
  "NEON_DATABASE_URL",
] as const;

const SHARED_CHAMPION_RECONCILE_CONNECTION_ENV_KEYS = [
  "POSTGRES_URL_NON_POOLING",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_WRITE_URL",
  "POSTGRES_URL",
  "DATABASE_URL",
  "NEON_DATABASE_URL",
] as const;

export type SharedChampionConnectionEnvKey =
  | typeof SHARED_CHAMPION_WRITE_CONNECTION_ENV_KEYS[number]
  | typeof SHARED_CHAMPION_READ_CONNECTION_ENV_KEYS[number]
  | typeof SHARED_CHAMPION_RECONCILE_CONNECTION_ENV_KEYS[number];

export type SharedChampionConnectionSelection = {
  connectionString: string;
  envKey: SharedChampionConnectionEnvKey;
};

const warnedConnectionSelections = new Set<string>();

function isProductionDatabaseMode(): boolean {
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}

function getSharedChampionConnectionEnvKeys(kind: PoolKind): readonly SharedChampionConnectionEnvKey[] {
  return kind === "write"
    ? SHARED_CHAMPION_WRITE_CONNECTION_ENV_KEYS
    : SHARED_CHAMPION_READ_CONNECTION_ENV_KEYS;
}

function formatConnectionEnvKeys(kind: PoolKind): string {
  return getSharedChampionConnectionEnvKeys(kind).join(", ");
}

function formatReconcileConnectionEnvKeys(): string {
  return SHARED_CHAMPION_RECONCILE_CONNECTION_ENV_KEYS.join(", ");
}

function maybeWarnOnConnectionAlias(kind: PoolKind, selection: SharedChampionConnectionSelection): void {
  if (!isProductionDatabaseMode()) return;

  const preferredEnvKey = kind === "write" ? "POSTGRES_WRITE_URL" : "POSTGRES_READ_URL";
  if (selection.envKey === preferredEnvKey) return;

  const warningKey = `${kind}:${selection.envKey}`;
  if (warnedConnectionSelections.has(warningKey)) return;
  warnedConnectionSelections.add(warningKey);

  console.warn(
    `[shared-champion] using ${selection.envKey} for the ${kind} database connection. `
    + `Set ${preferredEnvKey} to make the deployment-specific override explicit.`,
  );
}

export function resolvePgConnectionSelection(
  kind: PoolKind,
  env: NodeJS.ProcessEnv = process.env,
): SharedChampionConnectionSelection {
  for (const envKey of getSharedChampionConnectionEnvKeys(kind)) {
    const candidate = env[envKey];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return {
        connectionString: candidate.trim(),
        envKey,
      };
    }
  }

  throw new Error(
    kind === "write"
      ? `Missing Postgres write connection string. Configure one of: ${formatConnectionEnvKeys("write")}.`
      : `Missing Postgres read connection string. Configure one of: ${formatConnectionEnvKeys("read")}.`,
  );
}

export function resolveSharedChampionReconcileConnectionSelection(
  env: NodeJS.ProcessEnv = process.env,
): SharedChampionConnectionSelection {
  for (const envKey of SHARED_CHAMPION_RECONCILE_CONNECTION_ENV_KEYS) {
    const candidate = env[envKey];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return {
        connectionString: candidate.trim(),
        envKey,
      };
    }
  }

  throw new Error(
    `Missing Postgres reconcile connection string. Configure one of: ${formatReconcileConnectionEnvKeys()}.`,
  );
}

export function resolveSharedChampionReconcileConnectionString(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return normalizePgConnectionString(
    resolveSharedChampionReconcileConnectionSelection(env).connectionString,
  ).connectionString;
}

export function resolvePgConnectionString(
  kind: PoolKind,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const selection = resolvePgConnectionSelection(kind, env);
  if (env === process.env) {
    maybeWarnOnConnectionAlias(kind, selection);
  }
  return normalizePgConnectionString(selection.connectionString).connectionString;
}

function hasPgConnectionString(kind: PoolKind): boolean {
  try {
    return resolvePgConnectionString(kind).length > 0;
  } catch {
    return false;
  }
}

function parseConnectionTarget(connectionString: string) {
  // node-postgres gives URL parameters precedence over the supplied ssl
  // object, and a host parameter overrides the authority. Validate before
  // constructing any client. Never include connection details in errors.
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("Expected a valid PostgreSQL connection URL."); }
  const params = url.searchParams;
  if (!["postgres:", "postgresql:"].includes(url.protocol)
      || ["host", "sslmode", "ssl"].some(key => params.getAll(key).length > 1)) {
    throw new Error("Expected an unambiguous PostgreSQL connection URL.");
  }
  const host = (params.get("host") || url.hostname).toLowerCase();
  if (!host) throw new Error("Expected an explicit PostgreSQL target.");
  const local = host.startsWith("/") || ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host);
  const mode = params.get("sslmode")?.trim().toLowerCase() ?? null;
  if (!local) {
    const ssl = params.get("ssl");
    if ((mode !== null && !["prefer", "require", "verify-ca", "verify-full"].includes(mode))
        || (ssl !== null && ssl !== "true" && ssl !== "1")
        || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
      throw new Error("Remote PostgreSQL connections require verified TLS.");
    }
  }
  return { url, local, mode };
}

export function normalizePgConnectionString(connectionString: string): {
  connectionString: string;
  sslModeBefore: string | null;
  sslModeAfter: string | null;
} {
  const { url, local, mode } = parseConnectionTarget(connectionString);
  if (!local && mode !== null && url.searchParams.get("sslmode") !== "verify-full") {
    url.searchParams.set("sslmode", "verify-full");
    return { connectionString: url.toString(), sslModeBefore: mode, sslModeAfter: "verify-full" };
  }
  return { connectionString, sslModeBefore: mode, sslModeAfter: mode };
}

export function resolveSslConfig(connectionString: string): PoolConfig["ssl"] {
  const { url, local, mode } = parseConnectionTarget(connectionString);
  if (local) return undefined;
  if (mode !== null && url.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("Normalize the remote PostgreSQL URL before opening a verified TLS connection.");
  }
  return { rejectUnauthorized: true };
}

const pools: Partial<Record<PoolKind, Pool>> = {};

export function getPool(kind: PoolKind): Pool {
  const existing = pools[kind];
  if (existing) return existing;

  const connectionString = resolvePgConnectionString(kind);
  const pool = new Pool({
    connectionString,
    max: kind === "write" ? 4 : 2,
    idleTimeoutMillis: 5_000,
    ssl: resolveSslConfig(connectionString),
  });
  // pg removes failed idle clients itself. Handling the event keeps a lost
  // connection from crashing the process; the next query opens a new client.
  pool.on("error", () => {
    console.warn(`[shared-champion] ${kind} database pool discarded a failed idle connection.`);
  });
  attachDatabasePool(pool);
  pools[kind] = pool;
  return pool;
}

export function hasConfiguredSharedChampionDatabase(kind: PoolKind = "write"): boolean {
  return hasPgConnectionString(kind);
}
