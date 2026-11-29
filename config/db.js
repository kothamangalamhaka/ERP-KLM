// config/db.js
const { Pool, types } = require('pg');
require('dotenv').config();

// Keep PostgreSQL DATE (OID 1082) as raw 'YYYY-MM-DD' string to prevent UTC 1-day shift
types.setTypeParser(1082, (val) => val);

const pool = new Pool({
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    idleTimeoutMillis: 10000, 
  connectionTimeoutMillis: 5000,
});

module.exports = pool;