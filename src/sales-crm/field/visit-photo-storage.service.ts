import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { BadRequestException, Injectable } from '@nestjs/common';

export const UPLOAD_ROOT = path.join(process.cwd(), 'uploads', 'sales-crm');
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Magic-number check so a file cannot claim a type it is not. */
export function looksLike(buf: Buffer, mime: string): boolean {
  switch (mime) {
    case 'image/png':
      return buf
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/webp':
      return (
        buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
        buf.subarray(8, 12).toString('latin1') === 'WEBP'
      );
    default:
      return false;
  }
}

/** Visit photos on local disk, under names the server chooses. They are served only through the API. */
@Injectable()
export class CrmVisitPhotoStorage {
  check(file: Express.Multer.File | undefined): Express.Multer.File {
    if (!file) throw new BadRequestException('file is required');
    if (!EXTENSIONS[file.mimetype])
      throw new BadRequestException('A visit photo must be JPEG, PNG or WebP');
    if (file.size > MAX_PHOTO_BYTES)
      throw new BadRequestException('The photo is larger than 8 MB');
    if (!looksLike(file.buffer, file.mimetype))
      throw new BadRequestException(
        'File content does not match its declared type',
      );
    return file;
  }

  /** Saves the file and returns its path relative to the upload folder. */
  async save(
    instituteId: string,
    visitId: number,
    file: Express.Multer.File,
  ): Promise<string> {
    const relative = [
      instituteId.replace(/[^a-zA-Z0-9_-]/g, '_'),
      'visits',
      String(visitId),
      `${randomUUID()}.${EXTENSIONS[file.mimetype]}`,
    ].join('/');
    const full = this.resolve(relative);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, file.buffer);
    return relative;
  }

  resolve(relative: string): string {
    const full = path.resolve(UPLOAD_ROOT, relative);
    if (!full.startsWith(path.resolve(UPLOAD_ROOT) + path.sep))
      throw new BadRequestException('Invalid file path');
    return full;
  }

  async remove(relative: string): Promise<void> {
    await fs.unlink(this.resolve(relative)).catch(() => undefined);
  }
}
