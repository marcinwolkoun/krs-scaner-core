/** Kontrola publicznego repozytorium: numery PESEL w plikach. Wypisuje plik i wiersz, nigdy numer. Użycie: npm run privacy:files */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { countPesel } from '../lib/sensitive.js';

/** Przerobione odpisy testowe z wymyślonymi osobami i numerami. */
const SYNTHETIC = /^worker\/test\/fixtures\/krs-pdf\/.*-dane-zmienione\.txt$/;
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1e8 }).split('\0').filter((f) => f && !SYNTHETIC.test(f));
let bad = 0;
for (const f of files) {
  readFileSync(`${root}/${f}`, 'utf8').split('\n').forEach((line, i) => { if (countPesel(line)) { bad++; console.error(`::error file=${f},line=${i + 1}::Możliwy numer PESEL`); } });
}
console.log(`Sprawdzono plików: ${files.length}, znaleziono: ${bad}`);
process.exitCode = bad ? 1 : 0;
