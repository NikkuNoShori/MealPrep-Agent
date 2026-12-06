// Proves the secret scan and hooks work, using made-up secrets in a temporary repo that is
// deleted afterwards. Needs Git and gitleaks.
// Usage: node test-secret-scan.cjs [settings file] (default: gitleaks.toml beside this script)
// To test an installed project: node test-secret-scan.cjs path/to/.gitleaks.toml
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');

const config = path.resolve(process.argv[2] || path.join(__dirname, 'gitleaks.toml'));
const run = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, encoding: 'utf8' });
// In the vault the hooks sit beside this file; in a project this file is in scripts/
const hookDir = [path.join(__dirname, 'githooks'), path.join(__dirname, '..', '.githooks')].find(d => fs.existsSync(d));
if (run('.', 'gitleaks', ['version']).status !== 0) {
  console.log('gitleaks was not found. Install it, or open a new terminal after installing.');
  process.exit(1);
}

const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const rand = (n, set = abc) => Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join('');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
// Built while running, so this file itself holds nothing a scanner would flag
const cases = {
  'GitHub token': () => `const t = "gh${'p'}_${rand(36)}";`,
  'Google OAuth client secret': () => `const g = "GOC${'SPX'}-${rand(28)}";`,
  'OpenRouter key': () => `const k = "sk-or-${'v1'}-${rand(64, '0123456789abcdef')}";`,
  'Signed token (JWT)': () => `const s = "${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'service_role', ref: rand(20) })}.${rand(43)}";`,
  'Assigned secret': () => `const JWT_${'SECRET'} = "${rand(48)}";`,
  'Database password': () => `const u = "postgres${'ql'}://app:${rand(20)}@db.example.net/x";`,
};
const places = ['src/code.js', 'docs/note.md'];

const failures = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-test-'));
try {
  const git = (...a) => run(dir, 'git', a);
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(dir, 'hooks'));
  for (const h of ['pre-commit', 'pre-push']) {
    fs.writeFileSync(path.join(dir, 'hooks', h), fs.readFileSync(path.join(hookDir, h), 'utf8').replace(/\r/g, ''), { mode: 0o755 });
  }
  git('config', 'core.hooksPath', 'hooks');
  fs.copyFileSync(config, path.join(dir, '.gitleaks.toml'));
  const write = (f, text) => {
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text + '\n');
  };

  write('src/clean.js', 'const greeting = "hello";');
  git('add', '.gitleaks.toml', 'src/clean.js');
  const clean = git('commit', '-qm', 'clean');
  if (clean.status !== 0) failures.push('a clean commit was blocked: ' + clean.stderr.trim().split('\n').pop());

  for (const [name, make] of Object.entries(cases)) {
    for (const place of places) {
      write(place, make());
      git('add', place);
      const blocked = git('commit', '-qm', 'test').status !== 0;
      console.log(`${blocked ? 'caught' : 'MISSED'}  ${name} in ${place}`);
      if (!blocked) failures.push(`${name} in ${place} was committed`);
      if (blocked) git('reset', '-q', '--', place);
      else git('reset', '-q', '--hard', 'HEAD~1');
      fs.rmSync(path.join(dir, place), { force: true });
    }
  }

  // A secret committed with the commit hook skipped must still be stopped at push
  run(dir, 'git', ['init', '-q', '--bare', 'remote.git']);
  git('remote', 'add', 'origin', 'remote.git');
  const first = git('push', '-q', 'origin', 'HEAD:main');
  if (first.status !== 0) failures.push('a clean push was blocked: ' + first.stderr.trim().split('\n').pop());
  write('src/code.js', cases['GitHub token']());
  git('add', 'src/code.js');
  git('commit', '-qm', 'skipped hook', '--no-verify');
  const pushed = git('push', '-q', 'origin', 'HEAD:main').status === 0;
  console.log(`${pushed ? 'MISSED' : 'caught'}  secret at push after the commit hook was skipped`);
  if (pushed) failures.push('a secret was pushed');
  const branch = git('push', '-q', 'origin', 'HEAD:new-branch').status === 0;
  console.log(`${branch ? 'MISSED' : 'caught'}  secret on a new branch at push`);
  if (branch) failures.push('a secret was pushed on a new branch');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

failures.forEach(f => console.log('FAIL: ' + f));
console.log(failures.length ? `${failures.length} failure(s).` : 'All checks passed.');
process.exitCode = failures.length ? 1 : 0;
