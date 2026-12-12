import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const idPattern = /^\d{5,25}$/;

export function validateDiscordIds(first, second) {
  const ids = [first.trim(), second.trim()];
  if (ids.some(id => !idPattern.test(id))) {
    throw new Error('Enter two valid Discord user IDs (digits only).');
  }
  if (ids[0] === ids[1]) throw new Error('The two Discord IDs must be different.');
  return ids;
}

export function bootstrapSql(ids, operationId) {
  const escaped = ids.map(id => `'${id}'`);
  const [first, second] = escaped;
  const [op1, op2] = [operationId, operationId].map(value => `'${value}'`);
  return `SELECT CASE WHEN count(*) = 2 THEN 1 ELSE json('invalid bootstrap targets') END
  FROM users WHERE discord_id IN (${first}, ${second}) AND status = 'active';
INSERT INTO audit(id, actor, action, subject, details)
  SELECT ${op1} || '-' || users.id, users.id, 'admin bootstrap', users.id,
    json_object('previousRole', users.role, 'role', 'admin', 'method', 'operator bootstrap')
  FROM users
  WHERE users.discord_id IN (${first}, ${second}) AND users.role <> 'admin';
UPDATE users SET role = 'admin'
  WHERE discord_id IN (${first}, ${second}) AND status = 'active';
`;
}

async function readIds() {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return validateDiscordIds(
      await rl.question('First registered Discord user ID: '),
      await rl.question('Second registered Discord user ID: '),
    );
  } finally {
    rl.close();
  }
}

function runWrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['wrangler', 'd1', 'execute', 'DB', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let errorText = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { errorText += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0
      ? resolve()
      : reject(new Error(`Wrangler failed (${code}). ${errorText.trim()}`)));
  });
}

async function main() {
  const remote = process.argv.includes('--remote');
  if (process.argv.slice(2).some(arg => arg !== '--remote')) {
    throw new Error('Usage: node scripts/bootstrap-admins.mjs [--remote]');
  }
  if (remote && process.env.ATLAS_BOOTSTRAP_ALLOW_REMOTE !== '1') {
    throw new Error('Remote bootstrap is disabled. An owner must set ATLAS_BOOTSTRAP_ALLOW_REMOTE=1 after release approval.');
  }
  const ids = await readIds();
  if (remote) {
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      if (await rl.question('Type REMOTE atlas-v2 after owner release approval: ') !== 'REMOTE atlas-v2') {
        throw new Error('Remote confirmation did not match.');
      }
    } finally {
      rl.close();
    }
  }

  const directory = await mkdtemp(join(tmpdir(), 'atlas-admin-bootstrap-'));
  const sqlPath = join(directory, 'bootstrap.sql');
  try {
    await writeFile(sqlPath, bootstrapSql(ids, randomUUID()), { encoding: 'utf8', mode: 0o600 });
    await runWrangler([remote ? '--remote' : '--local', '--file', sqlPath]);
    stdout.write('Bootstrap complete. The two registered accounts now have Admin access.\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
