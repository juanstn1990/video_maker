import { Pool } from 'pg'

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgres://lalala:lalala@194.163.143.253:5432/lalala?sslmode=disable'

// Log which DB we actually resolved (password masked) — if the Biblioteca
// ever looks empty right after a deploy, check this line in the deploy logs
// first: it tells you whether the app connected to the expected persistent
// DB or to a different one (e.g. one auto-provisioned by the hosting
// platform, overriding this default via its own DATABASE_URL env var).
try {
  const masked = new URL(DATABASE_URL)
  if (masked.password) masked.password = '***'
  console.log(`DB: conectando a ${masked.toString()} (via ${process.env.DATABASE_URL ? 'DATABASE_URL env' : 'fallback en código'})`)
} catch {
  console.log('DB: DATABASE_URL no es una URL válida, usando tal cual')
}

export const pool = new Pool({ connectionString: DATABASE_URL })

// Idle clients in the pool can throw async errors (e.g. the connection
// dropping); without this handler an unhandled 'error' event crashes the
// whole process instead of just logging and letting the pool reconnect.
pool.on('error', (err) => {
  console.error('DB: error inesperado en una conexión inactiva del pool:', err)
})

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS watermark_records (
      id          SERIAL PRIMARY KEY,
      job_id      VARCHAR(255) NOT NULL,
      phone       VARCHAR(50)  NOT NULL,
      song_name   VARCHAR(500) NOT NULL,
      output_filename VARCHAR(500) NOT NULL,
      output_path TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  // Migration: add input_path column if it doesn't exist
  await pool.query(`
    ALTER TABLE watermark_records ADD COLUMN IF NOT EXISTS input_path TEXT
  `)
  // Migration: store the actual file bytes in Postgres too, not just the
  // disk path — the disk (a Docker volume) is a separate failure domain
  // from the DB, so this is the backup of record if the volume is ever
  // wiped/recreated. Nullable: old rows keep serving from disk until
  // backfilled (see scripts/backfillFileData.ts).
  await pool.query(`
    ALTER TABLE watermark_records ADD COLUMN IF NOT EXISTS input_data BYTEA
  `)
  await pool.query(`
    ALTER TABLE watermark_records ADD COLUMN IF NOT EXISTS output_data BYTEA
  `)
  console.log('DB: tabla watermark_records lista')

  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_projects (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name        VARCHAR(500) NOT NULL DEFAULT 'Mi Video',
      config      JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  console.log('DB: tabla video_projects lista')
}
