import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type ServerSideEncryption,
} from '@aws-sdk/client-s3';

/**
 * ที่เก็บไฟล์แบบ S3 — ใช้ได้กับ AWS S3, Cloudflare R2, DigitalOcean Spaces, MinIO
 * และผู้ให้บริการที่รองรับ S3 API (เลือกที่มีศูนย์ข้อมูลในไทยหรือสิงคโปร์ตามแผน)
 */
export interface S3Settings {
  bucket: string;
  region: string;
  /** เว้นว่างสำหรับ AWS · ใส่ URL สำหรับ R2/Spaces/MinIO */
  endpoint: string | null;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  forcePathStyle: boolean;
  /** เข้ารหัสไฟล์ฝั่งผู้ให้บริการ (PDPA) — AES256 หรือ null ถ้าผู้ให้บริการไม่รองรับ header นี้ */
  sse: ServerSideEncryption | null;
}

export function s3SettingsFromEnv(env: NodeJS.ProcessEnv = process.env): S3Settings | null {
  const bucket = env.S3_BUCKET;
  if (!bucket) return null;
  // ค่าว่าง = ไม่ได้ตั้ง (docker compose ส่งตัวแปรที่ไม่ได้กำหนดมาเป็นสตริงว่าง)
  const endpoint = env.S3_ENDPOINT || null;
  const sse = env.S3_SSE || (endpoint ? 'none' : 'AES256');
  return {
    bucket,
    region: env.S3_REGION || 'ap-southeast-1',
    endpoint,
    accessKeyId: env.S3_ACCESS_KEY_ID || null,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY || null,
    forcePathStyle: (env.S3_FORCE_PATH_STYLE || (endpoint ? 'true' : 'false')) === 'true',
    sse: sse === 'none' ? null : (sse as ServerSideEncryption),
  };
}

export class S3Bucket {
  readonly client: S3Client;

  constructor(readonly settings: S3Settings) {
    this.client = new S3Client({
      region: settings.region,
      ...(settings.endpoint ? { endpoint: settings.endpoint } : {}),
      forcePathStyle: settings.forcePathStyle,
      // ไม่ใส่ key = ใช้สิทธิ์ของเครื่อง (เช่น IAM role) ตามลำดับมาตรฐานของ AWS SDK
      ...(settings.accessKeyId && settings.secretAccessKey
        ? { credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey } }
        : {}),
    });
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.settings.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ...(this.settings.sse ? { ServerSideEncryption: this.settings.sse } : {}),
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.settings.bucket, Key: key }));
    if (!res.Body) throw new Error(`ไม่พบไฟล์ ${key}`);
    return Buffer.from(await res.Body.transformToByteArray());
  }

  /** รายการไฟล์ใต้ prefix (เรียงตามชื่อ) */
  async list(prefix: string): Promise<{ key: string; lastModified: Date | null; size: number }[]> {
    const out: { key: string; lastModified: Date | null; size: number }[] = [];
    let token: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.settings.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const o of res.Contents ?? []) {
        if (o.Key) out.push({ key: o.Key, lastModified: o.LastModified ?? null, size: o.Size ?? 0 });
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async delete(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      if (!batch.length) continue;
      await this.client.send(
        new DeleteObjectsCommand({ Bucket: this.settings.bucket, Delete: { Objects: batch.map((Key) => ({ Key })) } }),
      );
    }
  }
}
