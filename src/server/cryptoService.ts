import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // 256 bits

export class EncryptionConfigurationError extends Error {
  public readonly code = 'ENCRYPTION_KEY_MISSING';
  constructor(message: string) {
    super(message);
    this.name = 'EncryptionConfigurationError';
  }
}

export class TokenDecryptionError extends Error {
  public readonly code = 'TOKEN_DECRYPTION_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'TokenDecryptionError';
  }
}

function isPlaceholderEncryptionSecret(raw?: string): boolean {
  if (!raw) return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^<.+>$/.test(trimmed)) return true;
  if (
    /^(?:your[-_]|placeholder|changeme|replace[-_]|example[-_]|sample[-_]|insert[-_]|dummy[-_]|xxx+)/i.test(
      trimmed
    )
  ) {
    return true;
  }
  if (/your-32-character-encryption-key/i.test(trimmed)) {
    return true;
  }
  return trimmed.length < 16;
}

function resolveRawEncryptionSecret(): { secret: string; sourceVar: string } | null {
  const candidates: Array<{ name: string; value?: string }> = [
    {
      name: 'INSTAGRAM_TOKEN_ENCRYPTION_KEY',
      value: process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY
    },
    {
      name: 'ENCRYPTION_KEY',
      value: process.env.ENCRYPTION_KEY
    }
  ];

  for (const candidate of candidates) {
    const trimmed = candidate.value?.trim();
    if (trimmed && !isPlaceholderEncryptionSecret(trimmed)) {
      return { secret: trimmed, sourceVar: candidate.name };
    }
  }

  return null;
}

export function getEncryptionKeyConfigurationStatus(): {
  configured: boolean;
  sourceVar: string | null;
  reason?: string;
} {
  const resolved = resolveRawEncryptionSecret();
  if (!resolved) {
    return {
      configured: false,
      sourceVar: null,
      reason:
        'Stable server-side encryption key (INSTAGRAM_TOKEN_ENCRYPTION_KEY or ENCRYPTION_KEY) is missing or contains a placeholder value.'
    };
  }
  return {
    configured: true,
    sourceVar: resolved.sourceVar
  };
}

export function hasEncryptionKeyConfigured(): boolean {
  return getEncryptionKeyConfigurationStatus().configured;
}

function getEncryptionKey(): Buffer {
  const resolved = resolveRawEncryptionSecret();
  if (!resolved) {
    throw new EncryptionConfigurationError(
      'INSTAGRAM_TOKEN_ENCRYPTION_KEY or ENCRYPTION_KEY server-side environment variable is not configured with a stable non-placeholder key.'
    );
  }

  const secret = resolved.secret;

  // Deterministic 32-byte key derivation so the key stays identical across serverless instances & deployments
  let keyBuffer: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(secret)) {
    keyBuffer = Buffer.from(secret, 'hex');
  } else {
    keyBuffer = crypto.createHash('sha256').update(secret).digest();
  }

  if (keyBuffer.length !== KEY_LENGTH) {
    throw new EncryptionConfigurationError(
      'Encryption key must resolve to exactly 32 bytes.'
    );
  }

  return keyBuffer;
}

export interface EncryptedTokenResult {
  encryptedData: string; // format: iv:authTag:ciphertext (hex)
}

export function encryptAccessToken(plainToken: string): string {
  if (!plainToken || typeof plainToken !== 'string') {
    throw new Error('Access token to encrypt must be a non-empty string.');
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12); // 96-bit IV for GCM
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plainToken, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  // Return formatted string: iv:authTag:ciphertext
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

export function decryptAccessToken(encryptedData: string): string {
  if (!encryptedData || typeof encryptedData !== 'string') {
    throw new TokenDecryptionError('Encrypted token payload is missing or invalid.');
  }

  const key = getEncryptionKey();

  const parts = encryptedData.split(':');
  if (parts.length !== 3) {
    throw new TokenDecryptionError('Encrypted token payload format is invalid.');
  }

  const [ivHex, authTagHex, ciphertextHex] = parts;
  if (!/^[0-9a-fA-F]{24}$/.test(ivHex)) {
    throw new TokenDecryptionError('Encrypted token IV format or length is invalid.');
  }
  if (!/^[0-9a-fA-F]{32}$/.test(authTagHex)) {
    throw new TokenDecryptionError('Encrypted token authentication tag format is invalid.');
  }
  if (!ciphertextHex || !/^[0-9a-fA-F]+$/.test(ciphertextHex)) {
    throw new TokenDecryptionError('Encrypted token ciphertext format is invalid.');
  }

  try {
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertextHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    if (!decrypted) {
      throw new TokenDecryptionError('Decrypted token payload was empty.');
    }

    return decrypted;
  } catch (err: any) {
    if (err instanceof TokenDecryptionError || err instanceof EncryptionConfigurationError) {
      throw err;
    }
    throw new TokenDecryptionError(
      'Stored encrypted Instagram token could not be decrypted. Verify INSTAGRAM_TOKEN_ENCRYPTION_KEY / ENCRYPTION_KEY consistency across deployments and reconnect Instagram.'
    );
  }
}
