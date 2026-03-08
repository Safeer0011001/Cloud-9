const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const DB_PATH = path.join(__dirname, 'gallery.db');

async function unblock() {
    const SQL = await initSqlJs();
    if (!fs.existsSync(DB_PATH)) {
        console.log("No DB found.");
        return;
    }
    const db = new SQL.Database(fs.readFileSync(DB_PATH));

    db.run("DELETE FROM blocked_users");
    db.run("DELETE FROM blocked_ips");
    try {
        db.run("DELETE FROM global_settings");
    } catch (e) { }

    fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
    console.log("Successfully reset all blocks and un-froze app!");
}

unblock().catch(console.error);
