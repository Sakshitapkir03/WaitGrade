import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {pullSnapshotsFromSource, sweepTempFiles} from './pull-data.js';

function createFixtureSource(root: string): string {
  const src = join(root, 'src-v1');
  mkdirSync(join(src, 'stations'), {recursive: true});
  mkdirSync(join(src, 'feeds'), {recursive: true});

  const indexBuf = Buffer.from('{"specVersion":"0.1","stations":[]}', 'utf-8');
  const stationBuf = Buffer.from('{"code":"USSFO-MLBR"}', 'utf-8');
  const shardBuf = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);

  writeFileSync(join(src, 'index.json'), indexBuf);
  writeFileSync(join(src, 'stations', 'ussfo-mlbr.json'), stationBuf);
  writeFileSync(join(src, 'feeds', 'caltrain.schedule.capnp.bin'), shardBuf);

  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const manifest = {
    specVersion: '0.1',
    totalFiles: 3,
    totalBytes: indexBuf.length + stationBuf.length + shardBuf.length,
    files: {
      'index.json': {bytes: indexBuf.length, sha256: hash(indexBuf)},
      'stations/ussfo-mlbr.json': {
        bytes: stationBuf.length,
        sha256: hash(stationBuf),
      },
      'feeds/caltrain.schedule.capnp.bin': {
        bytes: shardBuf.length,
        sha256: hash(shardBuf),
      },
    },
  };
  writeFileSync(join(src, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return src;
}

describe('pull:data SHA-256 snapshot sync & integrity verification', () => {
  it('downloads all missing files, skips valid cached files, and prunes stale files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waitgrade-pull-'));
    try {
      const srcDir = createFixtureSource(root);
      const outDir = join(root, 'out-v1');
      mkdirSync(join(outDir, 'stations'), {recursive: true});
      writeFileSync(
        join(outDir, 'stations', 'stale.json'),
        '{"obsolete":true}',
      );

      const first = await pullSnapshotsFromSource({
        mode: 'source-dir',
        sourceDir: srcDir,
        outDir,
      });
      expect(first.totalFiles).toBe(3);
      expect(first.downloaded).toBe(3);
      expect(first.pruned).toBe(1);
      expect(existsSync(join(outDir, 'stations', 'stale.json'))).toBe(false);
      expect(existsSync(join(outDir, 'manifest.json'))).toBe(true);

      // Re-run with --if-missing -> immediate 0-fetch no-op
      const second = await pullSnapshotsFromSource({
        mode: 'source-dir',
        sourceDir: srcDir,
        outDir,
        ifMissing: true,
      });
      expect(second.upToDate).toBe(true);
      expect(second.downloaded).toBe(0);
      expect(second.skipped).toBe(3);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });

  it('rejects payload corruption whose SHA-256 mismatches manifest.json', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waitgrade-pull-bad-'));
    try {
      const srcDir = createFixtureSource(root);
      const outDir = join(root, 'out-v1');
      // Corrupt payload keeping identical length so SHA-256 check catches it
      const orig = readFileSync(join(srcDir, 'index.json'), 'utf-8');
      writeFileSync(join(srcDir, 'index.json'), orig.replace('0.1', '9.9'));

      await expect(
        pullSnapshotsFromSource({
          mode: 'source-dir',
          sourceDir: srcDir,
          outDir,
        }),
      ).rejects.toThrow(/SHA-256 mismatch/);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });

  it('sweeps orphaned .tmp.* files and retries transient HTTP 503 errors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waitgrade-pull-tmp-'));
    const origFetch = globalThis.fetch;
    try {
      const srcDir = createFixtureSource(root);
      const outDir = join(root, 'out-v1');
      mkdirSync(join(outDir, 'stations'), {recursive: true});
      mkdirSync(join(outDir, 'feeds'), {recursive: true});
      // Private files are R2-only, so HTTP mode can only refresh the public ones.
      for (const rel of ['index.json', 'feeds/caltrain.schedule.capnp.bin']) {
        writeFileSync(join(outDir, rel), readFileSync(join(srcDir, rel)));
      }
      writeFileSync(join(outDir, 'index.json.tmp.99999'), 'stale-tmp');
      writeFileSync(join(outDir, 'stations', 'x.json.tmp.12345'), 'stale-tmp');

      expect(sweepTempFiles(outDir)).toBe(2);

      let attempts = 0;
      globalThis.fetch = async (input) => {
        const url = String(input);
        const rel = url.replace('https://example.test/v1/', '');
        if (rel === 'stations/ussfo-mlbr.json' && attempts < 1) {
          attempts++;
          return new Response('busy', {status: 503});
        }
        return new Response(readFileSync(join(srcDir, rel)), {status: 200});
      };

      const res = await pullSnapshotsFromSource({
        mode: 'http',
        baseUrl: 'https://example.test/v1',
        outDir,
        retryDelayMs: 0,
      });
      expect(res.downloaded).toBe(1);
      expect(attempts).toBe(1);
      expect(sweepTempFiles(outDir)).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
      rmSync(root, {recursive: true, force: true});
    }
  });

  it('stops before downloading when HTTP mode needs private R2-only files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waitgrade-pull-private-'));
    const origFetch = globalThis.fetch;
    try {
      const srcDir = createFixtureSource(root);
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const rel = String(input).replace('https://example.test/v1/', '');
        requested.push(rel);
        return new Response(readFileSync(join(srcDir, rel)), {status: 200});
      };

      const pull = pullSnapshotsFromSource({
        mode: 'http',
        baseUrl: 'https://example.test/v1',
        outDir: join(root, 'out-v1'),
        retryDelayMs: 0,
      });

      await expect(pull).rejects.toThrow(
        'HTTP mode cannot download 2 private R2-only file(s), such as feeds/caltrain.schedule.capnp.bin',
      );
      expect(requested).toEqual(['manifest.json']);
    } finally {
      globalThis.fetch = origFetch;
      rmSync(root, {recursive: true, force: true});
    }
  });
});
