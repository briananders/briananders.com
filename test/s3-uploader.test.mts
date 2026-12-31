import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Readable } from 'node:stream';
import path from 'node:path';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, forgetModule, loadScript, makeTempDir, projectRoot, setEnv, stubModules, until
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);

/** S3 rejects larger DeleteObjects requests and never lists more per page. */
const S3_BATCH_LIMIT = 1000;

interface UploadParams {
  Bucket: string;
  Key: string;
  Body: Readable;
  ContentType: string;
  ACL: string;
  CacheControl: string;
}

interface UploadedObject extends Omit<UploadParams, 'Body'> {
  body: string;
}

interface AwsLog {
  /** Every AWS call in order, as `list`, `delete`, `upload` or `invalidate`. */
  calls: string[];
  buckets: Set<string>;
  deleteBatches: string[][];
  uploads: UploadedObject[];
  invalidations: Array<{ DistributionId: string; InvalidationBatch: { Paths: { Items: string[] } } }>;
  clientConfigs: Array<{ region: string; credentials: { accessKeyId: string } }>;
  mostUploadsAtOnce: number;
}

interface DeployOptions {
  bucketKeys?: string[];
  files?: Record<string, string>;
  env?: Record<string, string>;
  failOn?: 'list' | 'delete' | 'upload' | 'invalidate';
  /** Keys S3 refuses to delete. It still answers the request with 200 and lists them under `Errors`. */
  undeletable?: string[];
}

interface DeployResult extends AwsLog {
  output: ConsoleOutput;
  exitCodes: Array<number | undefined>;
}

/** Builds in-memory stand-ins for the AWS SDK packages, backed by a list of bucket keys. */
function fakeAws(
  bucketKeys: string[],
  failOn: DeployOptions['failOn'],
  undeletable: string[],
): { log: AwsLog; stubs: Record<string, unknown> } {
  const log: AwsLog = {
    calls: [],
    buckets: new Set(),
    deleteBatches: [],
    uploads: [],
    invalidations: [],
    clientConfigs: [],
    mostUploadsAtOnce: 0,
  };
  let uploadsInFlight = 0;

  /** Records a call, failing it when the test asks for that. */
  function record(call: NonNullable<DeployOptions['failOn']>): void {
    log.calls.push(call);
    if (failOn === call) throw new Error(`${call} was denied`);
  }

  class Command<Input> {
    input: Input;

    constructor(input: Input) {
      this.input = input;
    }
  }
  class ListObjectsV2Command extends Command<{ Bucket: string; ContinuationToken?: string }> {}
  class DeleteObjectsCommand extends Command<{ Bucket: string; Delete: { Objects: Array<{ Key: string }> } }> {}
  class CreateInvalidationCommand extends Command<AwsLog['invalidations'][number]> {}

  class S3Client {
    constructor(config: AwsLog['clientConfigs'][number]) {
      log.clientConfigs.push(config);
    }

    /** Answers list and delete commands the way S3 does. */
    async send(command: unknown): Promise<unknown> {
      if (command instanceof ListObjectsV2Command) {
        record('list');
        log.buckets.add(command.input.Bucket);
        const start = Number(command.input.ContinuationToken || 0);
        const end = start + S3_BATCH_LIMIT;
        if (bucketKeys.length === 0) return { IsTruncated: false };
        return {
          Contents: bucketKeys.slice(start, end).map((Key) => ({ Key })),
          IsTruncated: end < bucketKeys.length,
          NextContinuationToken: String(end),
        };
      }
      assert.ok(command instanceof DeleteObjectsCommand, 'the only other S3 command is a delete');
      record('delete');
      log.buckets.add(command.input.Bucket);
      const keys = command.input.Delete.Objects.map(({ Key }) => Key);
      assert.ok(keys.length > 0 && keys.length <= S3_BATCH_LIMIT, `S3 rejects a batch of ${keys.length}`);
      log.deleteBatches.push(keys);
      const refused = keys.filter((key) => undeletable.includes(key));
      if (refused.length === 0) return {};
      return { Errors: refused.map((Key) => ({ Key, Code: 'AccessDenied', Message: 'Access Denied' })) };
    }
  }

  class CloudFrontClient {
    /** Records an invalidation. */
    async send(command: CreateInvalidationCommand): Promise<unknown> {
      record('invalidate');
      log.invalidations.push(command.input);
      return { Invalidation: { Status: 'InProgress' } };
    }
  }

  class Upload {
    params: UploadParams;

    constructor({ params }: { params: UploadParams }) {
      this.params = params;
    }

    /** Reads the whole body, as a real upload would. */
    async done(): Promise<void> {
      uploadsInFlight += 1;
      log.mostUploadsAtOnce = Math.max(log.mostUploadsAtOnce, uploadsInFlight);
      const { Body, ...rest } = this.params;
      const chunks = await Body.toArray();
      uploadsInFlight -= 1;
      record('upload');
      log.buckets.add(rest.Bucket);
      log.uploads.push({ ...rest, body: Buffer.concat(chunks).toString() });
    }
  }

  class NodeHttpHandler {}

  return {
    log,
    stubs: {
      '@aws-sdk/client-s3': { S3Client, ListObjectsV2Command, DeleteObjectsCommand },
      '@aws-sdk/client-cloudfront': { CloudFrontClient, CreateInvalidationCommand },
      '@aws-sdk/lib-storage': { Upload },
      '@smithy/node-http-handler': { NodeHttpHandler },
    },
  };
}

/** Runs the uploader against a fake bucket and a temporary package folder until it finishes. */
async function deploy(t: TestContext, {
  bucketKeys = [], files = {}, env = {}, failOn, undeletable = [],
}: DeployOptions): Promise<DeployResult> {
  const realAwsVariables = Object.keys(process.env).filter((key) => /^(AWS_|CLOUDFRONT_|S3_UPLOAD_)/.test(key));
  setEnv(t, Object.fromEntries(realAwsVariables.map((key) => [key, undefined])));
  setEnv(t, {
    NODE_ENV: undefined,
    AWS_ACCESS_KEY: 'fake-access-key',
    AWS_SECRET_ACCESS_KEY: 'fake-secret-key',
    CLOUDFRONT_ID: 'FAKEDISTRIBUTION',
    ...env,
  });

  const packageDir = `${makeTempDir(t, files)}/`;
  const { log, stubs } = fakeAws(bucketKeys, failOn, undeletable);
  // stubModules throws if a fake isn't what the uploader would get, so a broken
  // stub stops the test here, before the script can contact AWS.
  stubModules(t, {
    ...stubs,
    './build/constants/directories.ts': () => ({ package: packageDir, build: `${projectRoot}/build/` }),
  });
  forgetModule(t, './build/helpers/production.ts');

  const output = captureConsole(t);
  const exitCodes = captureExit(t);
  loadScript(t, 's3-uploader.ts');
  await until(
    () => exitCodes.length > 0 || output.log.some((line) => line.startsWith('Run `blc')),
    'the deploy finishes',
  );
  return { ...log, output, exitCodes };
}

/** Lists uploaded keys alphabetically; upload order depends on the glob. */
function uploadedKeys({ uploads }: DeployResult): string[] {
  return uploads.map(({ Key }) => Key).sort();
}

describe('s3 uploader', () => {
  test('uploads new and always-fresh files, then deletes only objects missing from the build', async (t) => {
    const result = await deploy(t, {
      bucketKeys: ['index.html', 'old/index.html', 'images/kept.abc.png', 'images/gone.png', 'favicon.ico'],
      files: {
        'index.html': '<p>new</p>',
        'images/kept.abc.png': 'png',
        'styles/main.def.css': 'a{}',
        'favicon.ico': 'ico',
      },
    });

    assert.deepEqual(result.deleteBatches, [['old/index.html', 'images/gone.png']]);
    assert.deepEqual(
      uploadedKeys(result),
      ['favicon.ico', 'index.html', 'styles/main.def.css'],
      'an unchanged hashed image is not uploaded again',
    );
    assert.equal(result.uploads.find(({ Key }) => Key === 'index.html')?.body, '<p>new</p>');
    assert.deepEqual(result.calls, ['list', 'upload', 'upload', 'upload', 'delete']);
    assert.deepEqual(result.exitCodes, []);
    assert.ok(result.output.log.includes('5 files to change'));
    assert.ok(result.output.log.includes('3/3: 100%'));
  });

  test('never deletes data other repositories publish, even JSON that is missing locally', async (t) => {
    const allowlist: string[] = require('../s3-upload-allowlist.json');
    const externalKeys = allowlist.map((prefix) => `${prefix.slice(1)}latest.json`);
    assert.deepEqual(externalKeys, [
      'band-news/latest.json', 'last-fm-history/latest.json', 'data/latest.json', 'movies/latest.json'
    ]);

    const result = await deploy(t, { bucketKeys: [...externalKeys, '/data/slashed.json', 'database/old.json'] });
    assert.deepEqual(result.deleteBatches, [['database/old.json']], 'only the full folder name is protected');
  });

  test('lists every page of a large bucket and deletes in batches S3 accepts', async (t) => {
    const bucketKeys = Array.from({ length: 2500 }, (_, i) => `old/${i}.css`);
    const result = await deploy(t, { bucketKeys });
    assert.equal(result.calls.filter((call) => call === 'list').length, 3);
    assert.deepEqual(result.deleteBatches.map((batch) => batch.length), [1000, 1000, 500]);
    assert.deepEqual(result.deleteBatches.flat(), bucketKeys);
  });

  test('makes no delete or upload request when bucket and package are empty', async (t) => {
    const result = await deploy(t, {});
    assert.deepEqual(result.calls, ['list']);
    assert.deepEqual(result.exitCodes, []);
  });

  test('sends each file type with its content type and a cache lifetime that fits', async (t) => {
    const fresh = 'no-cache,no-store';
    const cached = 'max-age=15552000,public';
    const expected: Record<string, [string, string]> = {
      'a.html': ['text/html; charset=UTF-8', fresh],
      'a.htm': ['text/html; charset=UTF-8', cached],
      'a.html.gz': ['application/gzip', fresh],
      'a.json': ['application/json', fresh],
      'a.xml': ['application/xml; charset=UTF-8', fresh],
      'a.txt': ['text/plain; charset=UTF-8', fresh],
      'a.css': ['text/css; charset=UTF-8', cached],
      'a.css.gz': ['application/gzip', cached],
      'a.js': ['text/javascript; charset=UTF-8', cached],
      'a.svg': ['image/svg+xml', cached],
      'a.png': ['image/png', cached],
      'a.webp': ['image/webp', cached],
      'a.avif': ['image/avif', cached],
      'a.gif': ['image/gif', cached],
      'a.jpg': ['image/jpeg', cached],
      'a.jpeg': ['image/jpeg', cached],
      'a.ico': ['image/vnd.microsoft.icon', cached],
      'a.mp3': ['audio/mpeg', cached],
      'a.mp4': ['video/mp4', cached],
      'a.webm': ['video/webm', cached],
      'a.mpeg': ['video/mpeg', cached],
      'a.zip': ['application/zip', cached],
      'a.woff2': ['application/octet-stream', cached],
      LICENSE: ['application/octet-stream', cached],
    };
    const files = Object.fromEntries(Object.keys(expected).map((name) => [name, 'x']));
    const { uploads } = await deploy(t, { files });

    const actual = Object.fromEntries(uploads.map((upload) => [
      upload.Key, [upload.ContentType, upload.CacheControl]
    ]));
    assert.deepEqual(actual, expected);
    assert.ok(uploads.every(({ ACL }) => ACL === 'public-read'));
  });

  test('a staging deploy touches only the staging bucket and leaves CloudFront alone', async (t) => {
    const result = await deploy(t, { bucketKeys: ['old.css'], files: { 'index.html': 'x' } });
    assert.deepEqual([...result.buckets], ['staging.briananders.com']);
    assert.deepEqual(result.invalidations, []);
    assert.ok(result.clientConfigs.every(({ credentials }) => credentials.accessKeyId === 'fake-access-key'));
  });

  test('a production deploy uses the www bucket and invalidates every path last', async (t) => {
    const result = await deploy(t, {
      bucketKeys: ['old.css'], files: { 'index.html': 'x', 'b.css': 'x' }, env: { NODE_ENV: 'production' },
    });
    assert.deepEqual([...result.buckets], ['www.briananders.com']);
    assert.deepEqual(result.calls, ['list', 'upload', 'upload', 'delete', 'invalidate']);
    assert.equal(result.invalidations[0].DistributionId, 'FAKEDISTRIBUTION');
    assert.deepEqual(result.invalidations[0].InvalidationBatch.Paths.Items, ['/*']);
  });

  test('logs an encoded public URL that names the region outside us-east-1', async (t) => {
    const files = { 'downloads/my file.zip': 'x' };
    const virginia = await deploy(t, { files });
    assert.ok(virginia.output.log.some((line) => line.endsWith(
      'https://staging.briananders.com.s3.amazonaws.com/downloads/my%20file.zip',
    )));

    const oregon = await deploy(t, { files, env: { AWS_REGION: 'us-west-2' } });
    assert.equal(oregon.clientConfigs[0].region, 'us-west-2');
    assert.ok(oregon.output.log.some((line) => line.endsWith(
      'https://staging.briananders.com.s3.us-west-2.amazonaws.com/downloads/my%20file.zip',
    )));
  });

  test('S3_UPLOAD_CONCURRENCY limits how many files upload at once', async (t) => {
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${i}.css`, 'x']));
    const limited = await deploy(t, { files, env: { S3_UPLOAD_CONCURRENCY: '3' } });
    assert.equal(limited.mostUploadsAtOnce, 3);
    assert.equal(limited.uploads.length, 12);

    const unlimited = await deploy(t, { files });
    assert.equal(unlimited.mostUploadsAtOnce, 12);
  });

  test('exits 1 without changing the bucket when listing fails', async (t) => {
    const result = await deploy(t, { bucketKeys: ['old.css'], files: { 'a.css': 'x' }, failOn: 'list' });
    assert.deepEqual(result.exitCodes, [1]);
    assert.deepEqual(result.calls, ['list']);
    assert.match(result.output.error[0], /list was denied/);
  });

  test('exits 1 with the new files in place when a delete fails', async (t) => {
    const result = await deploy(t, { bucketKeys: ['old.css'], files: { 'a.css': 'x' }, failOn: 'delete' });
    assert.deepEqual(result.exitCodes, [1]);
    assert.deepEqual(uploadedKeys(result), ['a.css']);
  });

  test('leaves every object in the bucket when an upload fails', async (t) => {
    const result = await deploy(t, {
      bucketKeys: ['index.html', 'old.html', 'old.css'], files: { 'index.html': 'x' }, failOn: 'upload',
    });
    assert.deepEqual(result.exitCodes, [1]);
    assert.deepEqual(result.calls, ['list', 'upload']);
    assert.deepEqual(result.deleteBatches, []);
  });

  test('names every object S3 refuses to delete, finishes the deploy, then exits 1', async (t) => {
    const bucketKeys = Array.from({ length: 1500 }, (_, i) => `old/${i}.css`);
    const result = await deploy(t, {
      bucketKeys,
      files: { 'a.css': 'x' },
      env: { NODE_ENV: 'production' },
      undeletable: ['old/3.css', 'old/1400.css'],
    });
    assert.deepEqual(result.exitCodes, [1]);
    const errors = result.output.error.join('\n');
    assert.match(errors, /old\/3\.css.*AccessDenied/);
    assert.match(errors, /old\/1400\.css.*AccessDenied/, 'failures in every batch are reported');
    assert.doesNotMatch(errors, /old\/4\.css/);
    assert.deepEqual(uploadedKeys(result), ['a.css']);
    assert.equal(result.invalidations.length, 1, 'visitors still get the new files');
  });

  test('exits 1 without invalidating CloudFront when a production upload fails', async (t) => {
    const result = await deploy(t, {
      files: { 'a.css': 'x' }, env: { NODE_ENV: 'production' }, failOn: 'upload',
    });
    assert.deepEqual(result.exitCodes, [1]);
    assert.deepEqual(result.invalidations, []);
    assert.ok(!result.output.log.includes('Upload Complete'));
  });

  test('reads the package folder it was given, not the real one', async (t) => {
    const result = await deploy(t, { files: { 'only.css': 'x' } });
    assert.deepEqual(uploadedKeys(result), ['only.css']);
    assert.ok(result.output.log.every((line) => !line.includes(path.join(projectRoot, 'package'))));
  });
});
