import assert from "node:assert/strict";
import test from "node:test";

import {
  getSheetNameForRelation,
  serializeWorkbookCell,
} from "./lib/postgresAuditExport.js";

test("aliases long daily rollup relation names to a valid worksheet name", () => {
  assert.equal(getSheetNameForRelation("shared_champion_daily_rollups_v1"), "daily_rollups_v1");
  assert.equal(getSheetNameForRelation("shared_champion_name_rollups_v1"), "shared_champion_name_rollups_v1");
});

test("serializes workbook cells deterministically", () => {
  assert.equal(serializeWorkbookCell(null), "");
  assert.equal(serializeWorkbookCell("null"), "null");
  assert.equal(serializeWorkbookCell([1, 0, 2]), "[1,0,2]");
  assert.equal(serializeWorkbookCell({ splits: [[1200, 3, 1, 7, 5, 0]] }), '{"splits":[[1200,3,1,7,5,0]]}');
  assert.equal(serializeWorkbookCell(new Date("2026-03-08T02:07:33.473Z")), "2026-03-08T02:07:33.473Z");
  assert.equal(serializeWorkbookCell({ updated: true, score: 573 }), "{\"updated\":true,\"score\":573}");
});

test("private exports refuse unverified remote URLs before opening a connection", async () => {
  const { exportPostgresAudit } = await import("./lib/postgresAuditExport.js");
  await assert.rejects(exportPostgresAudit({ env: {
    POSTGRES_READ_URL: "postgresql://db.example/scores?sslmode=disable",
  } }), /verified TLS/);
});
