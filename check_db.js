const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

initSqlJs().then(SQL => {
    const buf = fs.readFileSync(path.join(__dirname, 'gallery.db'));
    const db = new SQL.Database(buf);
    const tables = db.exec("SELECT name, sql FROM sqlite_master WHERE type='table'");
    fs.writeFileSync('schema.json', JSON.stringify(tables, null, 2));
});
