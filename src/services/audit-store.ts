import * as SQLite from 'expo-sqlite';

export type ReceiptStatus = 'submitted' | 'confirmed' | 'pending_unknown' | 'blocked' | 'rejected' | 'failed';

export interface AuditReceipt {
  id?: number;
  schema_version: string;
  policy_version: string;
  network: 'devnet' | 'mainnet-beta';
  intent_hash: string;
  recipient: string;
  amount_display: string;
  market_evidence_time: string;
  policy_result: string;
  wallet_approval: 'received' | 'rejected' | 'blocked_before_wallet';
  transaction_signature: string | null;
  confirmation_status: ReceiptStatus;
  created_at: string;
}

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      try {
        const db = await SQLite.openDatabaseAsync('scanguard_audit.db');
        await db.execAsync(`
          CREATE TABLE IF NOT EXISTS audit_receipts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            schema_version TEXT NOT NULL,
            policy_version TEXT NOT NULL,
            network TEXT NOT NULL,
            intent_hash TEXT NOT NULL,
            recipient TEXT NOT NULL,
            amount_display TEXT NOT NULL,
            market_evidence_time TEXT NOT NULL,
            policy_result TEXT NOT NULL,
            wallet_approval TEXT NOT NULL,
            transaction_signature TEXT,
            confirmation_status TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
        `);
        return db;
      } catch (err) {
        dbPromise = null;
        throw err;
      }
    })();
  }
  return dbPromise;
}

export async function saveAuditReceipt(receipt: Omit<AuditReceipt, 'id'>): Promise<number> {
  const db = await getDb();
  const res = await db.runAsync(
    `INSERT INTO audit_receipts (
      schema_version, policy_version, network, intent_hash, recipient,
      amount_display, market_evidence_time, policy_result, wallet_approval,
      transaction_signature, confirmation_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      receipt.schema_version,
      receipt.policy_version,
      receipt.network,
      receipt.intent_hash,
      receipt.recipient,
      receipt.amount_display,
      receipt.market_evidence_time,
      receipt.policy_result,
      receipt.wallet_approval,
      receipt.transaction_signature,
      receipt.confirmation_status,
      receipt.created_at,
    ]
  );
  return res.lastInsertRowId;
}

export async function updateReceiptStatus(id: number, status: ReceiptStatus): Promise<void> {
  const db = await getDb();
  await db.runAsync(`UPDATE audit_receipts SET confirmation_status = ? WHERE id = ?`, [status, id]);
}

export async function listAuditReceipts(limit = 30): Promise<AuditReceipt[]> {
  const db = await getDb();
  return db.getAllAsync<AuditReceipt>(`SELECT * FROM audit_receipts ORDER BY id DESC LIMIT ?`, [limit]);
}
