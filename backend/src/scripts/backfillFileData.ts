// One-off migration: populate input_data/output_data (bytea) for
// watermark_records rows created before those columns existed, by reading
// the files still on disk right now. Run this ONCE on the server, before
// the disk/volume they're sitting on could be lost — after this runs,
// Biblioteca downloads for these rows no longer depend on the disk at all.
//
// Usage (from inside the running container):
//   docker exec -it video-maker node_modules/.bin/tsx src/scripts/backfillFileData.ts
import fs from 'fs'
import { pool } from '../db'

async function main() {
  const { rows } = await pool.query(
    `SELECT id, input_path, output_path
     FROM watermark_records
     WHERE input_data IS NULL AND output_data IS NULL`,
  )

  console.log(`Encontrados ${rows.length} registro(s) sin respaldo en la base de datos.`)

  let updated = 0
  let missing = 0
  let failed = 0

  for (const row of rows) {
    try {
      const inputExists = row.input_path && fs.existsSync(row.input_path)
      const outputExists = row.output_path && fs.existsSync(row.output_path)

      if (!inputExists && !outputExists) {
        console.warn(`  [id=${row.id}] ninguno de los dos archivos existe en disco — se omite`)
        missing++
        continue
      }

      const inputData = inputExists ? fs.readFileSync(row.input_path) : null
      const outputData = outputExists ? fs.readFileSync(row.output_path) : null

      await pool.query(
        `UPDATE watermark_records SET input_data = $1, output_data = $2 WHERE id = $3`,
        [inputData, outputData, row.id],
      )
      updated++
      console.log(`  [id=${row.id}] respaldado OK`)
    } catch (err) {
      failed++
      console.error(`  [id=${row.id}] error:`, (err as Error).message)
    }
  }

  console.log(`\nListo. Respaldados: ${updated}. Sin archivo en disco: ${missing}. Fallidos: ${failed}.`)
  await pool.end()
}

main().catch((err) => {
  console.error('Error fatal en el backfill:', err)
  process.exit(1)
})
