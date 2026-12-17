// node serve.mjs  -> serves this folder over HTTPS on your LAN (phones only allow the camera on https/localhost)
import https from 'https'; import fs from 'fs'; import os from 'os'; import { execSync } from 'child_process';
const PORT = +process.env.PORT || 8443;
if (!fs.existsSync('cert.pem')) {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => 'IP:' + i.address);
  execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 -subj "/CN=espa-tryon" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,${ips.join(',')}"`, { stdio: 'ignore' });
}
const types = { '.html': 'text/html', '.glb': 'model/gltf-binary' };
https.createServer({ key: fs.readFileSync('key.pem'), cert: fs.readFileSync('cert.pem') }, (req, res) => {
  const f = req.url.startsWith('/vosto') ? 'vosto-baby-silk-faggio.glb' : 'index.html';
  res.writeHead(200, { 'content-type': types[f.slice(f.lastIndexOf('.'))] }); fs.createReadStream(f).pipe(res);
}).listen(PORT, '0.0.0.0', () => {
  console.log('Open on your phone (same Wi-Fi), accept the certificate warning once:');
  for (const i of Object.values(os.networkInterfaces()).flat()) if (i.family === 'IPv4' && !i.internal) console.log(`  https://${i.address}:${PORT}`);
});
