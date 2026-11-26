import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsAuditService } from '../common/accounts-audit.service';
import { ACCOUNTS_ENTITY } from '../common/accounts-entities';
import { AccountsPlatformUser } from '../auth/accounts-auth.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { AccActor, accScopeOf } from '../common/acc-actor';
import { CreateVoucherAttachmentDto } from './dto/create-attachment.dto';

const UPLOAD_ROOT = path.join(process.cwd(), 'uploads', 'accounts');
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const MAX_SIZE_BYTES = 10 * 1024 * 1024;

@Injectable()
export class VoucherAttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AccountsAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async upload(file: Express.Multer.File, dto: CreateVoucherAttachmentDto, actor: AccActor) {
    const { eddva_user_id: userId, institute_id: instituteId } = actor;
    if (!file) throw new BadRequestException('file is required');
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) throw new BadRequestException(`File type "${file.mimetype}" is not allowed`);
    if (file.size > MAX_SIZE_BYTES) throw new BadRequestException('File exceeds the 10MB size limit');

    const voucher = await this.prisma.voucher.findFirst({ where: { id: dto.voucherId, instituteId, AND: [accScopeOf(actor, 'Voucher')] } });
    if (!voucher) throw new NotFoundException(`Voucher ${dto.voucherId} not found`);
    if (voucher.branchId) await this.branchGate.assertWritable(voucher.branchId);

    const dir = path.join(UPLOAD_ROOT, voucher.id);
    fs.mkdirSync(dir, { recursive: true });
    const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const fullPath = path.join(dir, safeName);
    fs.writeFileSync(fullPath, file.buffer);

    const attachment = await this.prisma.voucherAttachment.create({
      data: {
        voucherId: voucher.id,
        fileUrl: path.relative(process.cwd(), fullPath).split(path.sep).join('/'),
        uploadedBy: userId,
      },
    });

    await this.auditService.log({
      userId,
      entityType: ACCOUNTS_ENTITY.VOUCHER_ATTACHMENT,
      entityId: attachment.id,
      action: 'UPLOAD',
      metadata: { voucherId: voucher.id, fileName: file.originalname },
    });

    return attachment;
  }

  async findAll(voucherId: string, actor: AccActor) {
    const voucher = await this.prisma.voucher.findFirst({ where: { id: voucherId, instituteId: actor.institute_id, AND: [accScopeOf(actor, 'Voucher')] } });
    if (!voucher) throw new NotFoundException(`Voucher ${voucherId} not found`);
    return this.prisma.voucherAttachment.findMany({ where: { voucherId }, orderBy: { uploadedAt: 'desc' } });
  }

  /**
   * Scoped through the parent voucher: an attachment has no institute column
   * of its own, so an id-only lookup would let one institute read or delete
   * another's file by guessing an id. A miss is reported as not-found rather
   * than forbidden so ids in other tenants are not confirmed to exist.
   */
  private async findOne(id: string, actor: AccActor) {
    const attachment = await this.prisma.voucherAttachment.findFirst({
      where: { id, voucher: { instituteId: actor.institute_id, AND: [accScopeOf(actor, 'Voucher')] } },
      include: { voucher: { select: { branchId: true } } },
    });
    if (!attachment) throw new NotFoundException(`Attachment ${id} not found`);
    return attachment;
  }

  async getFileForDownload(id: string, actor: AccActor) {
    const attachment = await this.findOne(id, actor);
    const absolutePath = path.join(process.cwd(), attachment.fileUrl);
    if (!fs.existsSync(absolutePath)) throw new NotFoundException('The stored file could not be found on disk');
    return { attachment, absolutePath };
  }

  async remove(id: string, actor: AccActor) {
    const userId = actor.eddva_user_id;
    const attachment = await this.findOne(id, actor);
    if (attachment.voucher.branchId) await this.branchGate.assertWritable(attachment.voucher.branchId);
    const absolutePath = path.join(process.cwd(), attachment.fileUrl);
    try {
      if (fs.existsSync(absolutePath)) fs.unlinkSync(absolutePath);
    } catch {
      /* best-effort disk cleanup — the DB record removal below is authoritative */
    }
    await this.prisma.voucherAttachment.delete({ where: { id } });
    await this.auditService.log({ userId, entityType: ACCOUNTS_ENTITY.VOUCHER_ATTACHMENT, entityId: id, action: 'DELETE' });
    return { deleted: true };
  }
}
