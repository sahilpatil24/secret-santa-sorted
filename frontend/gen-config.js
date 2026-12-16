// Run by Amplify at build time: writes config.js from environment variables set in the Amplify console.
import { writeFileSync } from 'node:fs';
const need = (k) => { if (!process.env[k]) { console.error(`Missing environment variable ${k}`); process.exit(1); } return process.env[k]; };
const cfg = { apiUrl: need('API_URL'), region: need('COGNITO_REGION'), clientId: need('USER_POOL_CLIENT_ID'), devAuth: false };
writeFileSync('config.js', `window.CONFIG = ${JSON.stringify(cfg)};\n`);
console.log('config.js written');
