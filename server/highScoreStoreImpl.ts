import { getPool } from "./store/connection.js";
import { ensureSchemaReady } from "./store/maintenance.js";
import { createPostgresStore } from "./store/postgres.js";

export {
  type SharedChampionRunTokenRecord,
  type SharedChampionAuditEvent,
  type SharedChampionStore,
} from "./store/types.js";
export {
  resolvePgConnectionSelection,
  resolveSharedChampionReconcileConnectionString,
  resolvePgConnectionString,
  normalizePgConnectionString,
  hasConfiguredSharedChampionDatabase,
} from "./store/connection.js";
export {
  planSharedChampionAcceptedRunBackfill,
  runSharedChampionSchemaMaintenance,
  reconcileSharedChampionStorage,
  validateSharedChampionConstraints,
} from "./store/maintenance.js";
export {
  createInMemorySharedChampionStore,
} from "./store/memory.js";

export function createPostgresSharedChampionStore() {
  return createPostgresStore(getPool, ensureSchemaReady);
}
