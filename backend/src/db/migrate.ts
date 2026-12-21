import { Pool } from 'pg';
import path from 'path';
import dotenv from 'dotenv';
import fs from 'fs';

dotenv.config({ path: path.resolve(__dirname, '../../../.env.local') });

async function main() {
    const pool = new Pool({
        // Prefer DIRECT_URL (:5432) for DDL/migrations when runtime DATABASE_URL uses Supavisor Transaction Mode (:6543)
        connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL,
    });

    console.log('Running 0003 migration manually...');
    const sqlFile = fs.readFileSync(path.resolve(__dirname, '../../drizzle/0003_faulty_charles_xavier.sql'), 'utf-8');
    
    const queries = sqlFile.split('--> statement-breakpoint').map(q => q.trim()).filter(q => q.length > 0);
    
    for (const query of queries) {
        console.log(`Executing: ${query}`);
        await pool.query(query);
    }
    
    console.log('Migrations complete!');
    await pool.end();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
