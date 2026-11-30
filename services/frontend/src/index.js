// Frontend service: serves the Arbor web UI and proxies /api to the gateway so
// the browser talks to a single origin (no CORS setup needed).
// Static files: precompressed (brotli/gzip), ETags, content-hashed asset URLs
// with long-lived caching - see ./static.js.
import { fileURLToPath } from 'node:url';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createService } from '../../_shared/index.js';
import { staticMiddleware } from './static.js';

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://gateway:3000';
const { app, start } = createService({ name: 'frontend', parseBody: false });

app.use('/api', createProxyMiddleware({ target: GATEWAY_URL, changeOrigin: true, pathRewrite: (p) => `/api${p}` }));
app.use(staticMiddleware(fileURLToPath(new URL('../public', import.meta.url))));

start();
