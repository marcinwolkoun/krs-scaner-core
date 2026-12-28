import postgres from 'postgres';
import { guardLogs } from '../lib/sensitive.js';

export type Sql = postgres.Sql<{}>;

/** Połączenie bezpośrednie z Postgresem Supabase (rola z uprawnieniami workera). */
export function connect(url = process.env.DATABASE_URL): Sql {
  if (!process.env.VITEST) guardLogs();
  if (!url) throw new Error('Brak DATABASE_URL');
  return postgres(url, { max: Number(process.env.DB_POOL ?? 5), idle_timeout: 30, prepare: false });
}
