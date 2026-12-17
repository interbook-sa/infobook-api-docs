import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('dist/content/endpoints');
if (!fs.existsSync(dir)) {
  console.error('No está dist/content/endpoints. El build no generó el contenido público.');
  process.exit(1);
}

for (const file of fs.readdirSync(dir)) {
  if (!file.endsWith('.json')) continue;
  const filePath = path.join(dir, file);
  const page = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!page || typeof page !== 'object' || !('source' in page)) continue;
  delete page.source;
  fs.writeFileSync(filePath, `${JSON.stringify(page, null, 2)}\n`);
}
