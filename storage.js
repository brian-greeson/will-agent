import { openNodeSqliteStorage } from
  "@earendil-works/pi-durable/storage/sqlite/node";

export const dataDir = "/models/agents/pi-durable";

export const dbPath = `${dataDir}/databases/agent.sqlite`;

export async function openStorage() {
  return await openNodeSqliteStorage(dbPath);
}
