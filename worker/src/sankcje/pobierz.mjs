/**
 * Pobiera polską listę sankcyjną MSWiA na komputerze (gov.pl nie odpowiada serwerom GitHuba) i wysyła ją do gałęzi
 * `dane-sankcje` tego repozytorium. Stamtąd czyta ją worker/src/cli/sankcje.ts. Bez zależności: Node 22.18+ i git.
 * Uruchamiane kilka razy dziennie, ale gov.pl pytamy najwyżej raz na 20 godzin, także przy kilku komputerach.
 *   node pobierz.mjs            sprawdź i w razie potrzeby odśwież
 *   node pobierz.mjs --na-sucho pobierz i policz, bez wysyłania
 * Repozytorium jest publiczne: zapisujemy tylko numery KRS lub NIP spółek i daty wpisu, bez nazw, osób i uzasadnień.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseSanctions, SANCTIONS_URL } from './lista.ts';

const REPO = process.env.SANKCJE_REPO ?? 'https://github.com/marcinwolkoun/krs-scaner-core.git';
const HOME = process.env.SANKCJE_HOME ?? join(homedir(), '.krs-scaner-sankcje');
const BRANCH = 'dane-sankcje';
const FRESH_HOURS = 20;
const dir = join(HOME, 'dane');
const file = join(dir, 'sankcje.json');
const dry = process.argv.includes('--na-sucho');

const log = (s) => console.log(`${new Date().toISOString()} ${s}`);
const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();

function sync() {
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dir, { recursive: true });
    git('init', '-q');
    git('remote', 'add', 'origin', REPO);
    git('config', 'user.name', 'Marcin');
    git('config', 'user.email', '308099776+marcinwolkoun@users.noreply.github.com');
    git('config', 'core.autocrlf', 'false');
  }
  if (!git('ls-remote', '--heads', 'origin', BRANCH)) { git('checkout', '-q', '--orphan', BRANCH); return null; }
  git('fetch', '-q', 'origin', `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`);
  git('checkout', '-q', '-f', '-B', BRANCH, `origin/${BRANCH}`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

try {
  const prev = dry ? null : sync();
  const age = prev ? (Date.now() - Date.parse(prev.fetchedAt)) / 3_600_000 : Infinity;
  if (age < FRESH_HOURS) {
    log(`Lista ma ${age.toFixed(1)} godz., nie trzeba jej odświeżać.`);
  } else {
    const res = await fetch(SANCTIONS_URL, { headers: { 'User-Agent': 'KRS-Scaner/0.1 (+public-registry-analytics)', Accept: 'text/html' }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`gov.pl odpowiedziało kodem ${res.status}`);
    const { entries, removed, updatedOn, rows } = parseSanctions(await res.text());
    if (entries < 100 || rows.length < 20 || !updatedOn || rows.length < (prev?.rows.length ?? 0) * 0.7) {
      throw new Error(`Lista wygląda na niepełną: podmiotów ${entries}, spółek z pełnym numerem ${rows.length}. Nic nie wysyłam.`);
    }
    if (dry) log(`Na sucho: podmiotów ${entries}, wykreślonych ${removed}, spółek ${rows.length}.`);
    else {
      const head = JSON.stringify({ source: SANCTIONS_URL, fetchedAt: new Date().toISOString(), updatedOn, entries, removed }).slice(0, -1);
      writeFileSync(file, `${head},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`);
      git('add', 'sankcje.json');
      git('commit', '-q', '-m', `Lista sankcyjna: ${rows.length} spółek`);
      try { git('push', '-q', 'origin', `${BRANCH}:${BRANCH}`); } catch (e) {
        // drugi komputer mógł wysłać listę w tej samej chwili; wtedy nasza jest zbędna
        const other = sync();
        if (!other || Date.now() - Date.parse(other.fetchedAt) > FRESH_HOURS * 3_600_000) throw e;
        log('Drugi komputer właśnie wysłał świeżą listę.');
        process.exit(0);
      }
      log(`Wysłano listę: podmiotów ${entries}, wykreślonych ${removed}, spółek ${rows.length}.`);
    }
  }
} catch (e) {
  const cause = e.cause?.code ? ` (${e.cause.code})` : '';
  log(`BŁĄD ${e.stderr?.trim() || e.message}${cause}`);
  process.exitCode = 1;
}
