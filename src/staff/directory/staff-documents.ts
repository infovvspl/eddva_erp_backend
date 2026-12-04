import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, ParseIntPipe, Post, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { PrismaService } from '../../prisma/prisma.service';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { StaffInstituteAdminViewOnlyGuard } from '../auth/staff-institute-admin-view-only.guard';
import { StaffJwtGuard } from '../auth/staff-jwt.guard';
import { StaffPermissionsGuard } from '../auth/staff-permissions.guard';
import { StaffUser } from '../auth/staff-user.decorator';
import type { HrActor } from '../common/hr-actor';
import { staffScopeOf } from '../common/hr-actor';
import { StaffAuditService } from '../common/staff-audit.service';

export const DOCUMENT_TYPES = ['id_proof', 'address_proof', 'qualification', 'experience', 'contract', 'other'] as const;
const MAX_BYTES = 10 * 1024 * 1024;
/** What may be kept, and the extension it is stored under. The first bytes must match: the browser's word is not taken. */
const KINDS: Record<string, { ext: string; magic: number[] }> = {
  'application/pdf': { ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  'image/jpeg': { ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
  'image/png': { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: 'docx', magic: [0x50, 0x4b, 0x03, 0x04] },
};
export const documentsRoot = () => path.join(process.cwd(), 'uploads', 'staff-documents');

export class UploadStaffDocumentDto {
  @IsIn(DOCUMENT_TYPES) doc_type: string;
  @IsString() @IsNotEmpty() @MaxLength(160) title: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'expires_on must be YYYY-MM-DD' }) expires_on?: string;
}

/** What the screen gets: never where the file is on the server. */
const SHOWN = { document_id: true, staff_id: true, doc_type: true, title: true, file_name: true, mime_type: true, size_bytes: true, expires_on: true, uploaded_by: true, created_at: true } as const;

/**
 * Employee documents (ID and address proof, certificates, contracts). Private: the files are not served as static files, only
 * through the signed-in download below, and only for staff inside the caller's reach.
 */
@Injectable()
export class StaffDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: StaffAuditService,
  ) {}

  private async staffInReach(actor: HrActor, staffId: number) {
    const institute_id = requireInstituteId(actor.institute_id);
    const staff = await this.prisma.staffMember.findFirst({ where: { AND: [{ staff_id: staffId, institute_id }, staffScopeOf(actor)] }, select: { staff_id: true } });
    if (!staff) throw new NotFoundException(`Staff member #${staffId} not found`);
    return institute_id;
  }

  private async find(actor: HrActor, staffId: number, documentId: number) {
    const institute_id = await this.staffInReach(actor, staffId);
    const doc = await this.prisma.staffDocument.findFirst({ where: { document_id: documentId, staff_id: staffId, institute_id } });
    if (!doc) throw new NotFoundException(`Document #${documentId} not found`);
    return doc;
  }

  async list(actor: HrActor, staffId: number) {
    const institute_id = await this.staffInReach(actor, staffId);
    return this.prisma.staffDocument.findMany({ where: { institute_id, staff_id: staffId }, select: SHOWN, orderBy: { created_at: 'desc' } });
  }

  async upload(actor: HrActor, staffId: number, dto: UploadStaffDocumentDto, file?: { originalname: string; mimetype: string; size: number; buffer: Buffer }) {
    const institute_id = await this.staffInReach(actor, staffId);
    if (!file) throw new BadRequestException('Choose a file');
    const kind = KINDS[file.mimetype];
    if (!kind || !kind.magic.every((b, i) => file.buffer[i] === b)) throw new BadRequestException('Only PDF, JPG, PNG and DOCX files can be kept');
    if (file.size > MAX_BYTES) throw new BadRequestException('The file is larger than 10 MB');

    // the stored name is ours: nothing the uploader typed becomes part of a path
    const relative = path.posix.join(String(staffId), `${randomUUID()}.${kind.ext}`);
    const absolute = path.join(documentsRoot(), relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, file.buffer);
    let doc;
    try {
      doc = await this.prisma.staffDocument.create({
        data: {
          institute_id, staff_id: staffId, doc_type: dto.doc_type, title: dto.title.trim(),
          file_name: path.basename(file.originalname).slice(0, 200), file_path: relative, mime_type: file.mimetype, size_bytes: file.size,
          expires_on: dto.expires_on ? new Date(`${dto.expires_on}T00:00:00.000Z`) : null, uploaded_by: actor.eddva_user_id,
        },
        select: SHOWN,
      });
    } catch (e) {
      fs.rmSync(absolute, { force: true });
      throw e;
    }
    await this.audit.log(actor, { entityType: 'staff_document', entityId: String(doc.document_id), action: 'upload' });
    return doc;
  }

  /** Every download is written to the audit trail. */
  async download(actor: HrActor, staffId: number, documentId: number) {
    const doc = await this.find(actor, staffId, documentId);
    const absolute = path.join(documentsRoot(), doc.file_path);
    if (!fs.existsSync(absolute)) throw new NotFoundException('The stored file could not be found');
    await this.audit.log(actor, { entityType: 'staff_document', entityId: String(documentId), action: 'download' });
    return { doc, absolute };
  }

  async remove(actor: HrActor, staffId: number, documentId: number) {
    const doc = await this.find(actor, staffId, documentId);
    await this.prisma.staffDocument.delete({ where: { document_id: documentId } });
    fs.rmSync(path.join(documentsRoot(), doc.file_path), { force: true });
    await this.audit.log(actor, { entityType: 'staff_document', entityId: String(documentId), action: 'delete' });
    return { deleted: true };
  }
}

@ApiTags('Staff / Documents')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StaffJwtGuard, StaffInstituteAdminViewOnlyGuard, StaffPermissionsGuard))
@Controller('api/staff/members/:staffId/documents')
export class StaffDocumentsController {
  constructor(private readonly svc: StaffDocumentsService) {}

  @Get()
  @RequirePlatformPermission('erp.hr.member.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  list(@StaffUser() actor: HrActor, @Param('staffId', ParseIntPipe) staffId: number) {
    return this.svc.list(actor, staffId);
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'update' })
  upload(@StaffUser() actor: HrActor, @Param('staffId', ParseIntPipe) staffId: number, @Body() dto: UploadStaffDocumentDto, @UploadedFile() file?: Express.Multer.File) {
    return this.svc.upload(actor, staffId, dto, file);
  }

  // reading the contents of an ID proof needs the manage permission, not just the view one
  @Get(':documentId/download')
  @ApiOperation({ summary: 'Download one document' })
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'update' })
  async download(@StaffUser() actor: HrActor, @Param('staffId', ParseIntPipe) staffId: number, @Param('documentId', ParseIntPipe) documentId: number, @Res({ passthrough: true }) res: Response) {
    const { doc, absolute } = await this.svc.download(actor, staffId, documentId);
    res.set({ 'Content-Type': doc.mime_type, 'Content-Disposition': `attachment; filename="${doc.file_name.replace(/["\\\r\n]/g, '_')}"`, 'X-Content-Type-Options': 'nosniff' });
    return new StreamableFile(fs.createReadStream(absolute));
  }

  @Delete(':documentId')
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'update' })
  remove(@StaffUser() actor: HrActor, @Param('staffId', ParseIntPipe) staffId: number, @Param('documentId', ParseIntPipe) documentId: number) {
    return this.svc.remove(actor, staffId, documentId);
  }
}
