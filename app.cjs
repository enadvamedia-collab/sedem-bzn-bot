'use strict';
// Zagonska datoteka za cPanel (Passenger), ki naloži samo CommonJS.
const path = require('node:path');
process.chdir(__dirname);
process.env.NODE_ENV = 'production';
import(require('node:url').pathToFileURL(path.join(__dirname, 'dist/api/server.js')).href).catch((e) => { console.error('Zagon ni uspel. Je bil izveden npm run build?', e.message); process.exit(1); });
