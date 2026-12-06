const fs = require('fs');
const path = require('path');
const logger = require('../logger');

/**
 * PostgreSQL migration runner.
 * Each file in migrations/ runs once, inside a transaction, and is recorded in
 * schema_migrations. A failing migration stops startup instead of being skipped.
 * Migrations 001-007 are written to be safe to re-run, because databases created
 * before this runner existed have no record of them.
 */
async function runMigrations(pool) {
    const migrationsDir = path.join(__dirname, '../migrations');
    const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();

    await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    const applied = new Set((await pool.query('SELECT filename FROM schema_migrations')).rows.map(r => r.filename));

    for (const file of files) {
        if (applied.has(file)) continue;

        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        const client = await pool.connect();
        try {
            logger.info(`Running migration: ${file}`);
            await client.query('BEGIN');
            await client.query(sql);
            await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            logger.error(`Migration ${file} failed: ${err.message}`);
            throw err;
        } finally {
            client.release();
        }
    }
    logger.info('Database migrations are up to date.');
}

module.exports = { runMigrations };
