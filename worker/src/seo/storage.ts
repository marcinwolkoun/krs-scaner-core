/** Zapis plików do Supabase Storage (REST) albo na dysk (testy, podgląd lokalny). */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface FileWriter { put(path: string, content: string, contentType: string, cacheControlSeconds: number): Promise<void> }

export class SupabaseStorageWriter implements FileWriter {
  constructor(private url: string, private serviceKey: string, private bucket: string) {}
  async put(path: string, content: string, contentType: string, cacheControlSeconds: number) {
    const res = await fetch(`${this.url.replace(/\/$/, '')}/storage/v1/object/${this.bucket}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.serviceKey}`, apikey: this.serviceKey,
        'Content-Type': contentType, 'x-upsert': 'true', 'cache-control': `max-age=${cacheControlSeconds}`,
      },
      body: content,
    });
    if (!res.ok) throw new Error(`Supabase Storage ${path}: HTTP ${res.status} ${await res.text()}`);
  }
}

export class LocalDirWriter implements FileWriter {
  constructor(private dir: string) {}
  async put(path: string, content: string) {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, path), content);
  }
}
