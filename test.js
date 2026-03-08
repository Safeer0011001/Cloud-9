const http = require('http');

async function run() {
    const req = http.get('http://localhost:3001/api/cloud/export-db', (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
            const parsed = JSON.parse(data);
            const b64 = parsed.payload;

            const postReq = http.request('http://localhost:3001/api/cloud/import-db', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                }
            }, (postRes) => {
                let postData = '';
                postRes.on('data', chunk => postData += chunk);
                postRes.on('end', () => console.log('Import res:', postRes.statusCode, postData));
            });
            postReq.write(JSON.stringify({ b64 }));
            postReq.end();
        });
    });
}
run();
