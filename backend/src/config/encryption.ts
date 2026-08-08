import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_SIZE = 32;
const IV_SIZE = 16;
const TAG_SIZE = 16;

let encryptionKey: Buffer;

function getOrGenerateKey(): Buffer {
  if (encryptionKey) return encryptionKey;

  const envKey = process.env.FERNET_KEY;
  if (envKey) {
    try {
      encryptionKey = Buffer.from(envKey, 'base64');
      if (encryptionKey.length !== KEY_SIZE) {
        throw new Error(`Invalid key size: expected ${KEY_SIZE} bytes`);
      }
      return encryptionKey;
    } catch (err) {
      throw new Error(`Failed to decode FERNET_KEY: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('FERNET_KEY must be configured in production');
  }

  // Generate new key
  encryptionKey = randomBytes(KEY_SIZE);
  console.warn(
    'FERNET_KEY is not configured; encrypted credentials will not survive a restart'
  );
  return encryptionKey;
}

export function initializeEncryption(): void {
  getOrGenerateKey();
}

export function encryptApiKey(plaintext: string): string {
  const key = getOrGenerateKey();
  const iv = randomBytes(IV_SIZE);

  const cipher = createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'binary');
  encrypted += cipher.final('binary');
  const tag = cipher.getAuthTag();

  const combined = Buffer.concat([
    iv,
    Buffer.from(encrypted, 'binary'),
    tag,
  ]);

  return combined.toString('base64');
}

export function decryptApiKey(ciphertext: string): string {
  const key = getOrGenerateKey();
  const combined = Buffer.from(ciphertext, 'base64');

  if (combined.length < IV_SIZE + TAG_SIZE) {
    throw new Error('Invalid ciphertext');
  }

  const iv = combined.subarray(0, IV_SIZE);
  const tag = combined.subarray(combined.length - TAG_SIZE);
  const encrypted = combined.subarray(IV_SIZE, combined.length - TAG_SIZE);

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  let decrypted = decipher.update(encrypted);
  decrypted = Buffer.concat([decrypted, decipher.final()]);

  return decrypted.toString('utf8');
}
