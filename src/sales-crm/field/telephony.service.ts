import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { PageQueryDto, isUniqueViolation, trim } from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import { normPhone } from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { CLOCK_SKEW_MS, CrmFieldRulesService } from './field-rules.service';

export const PROVIDER_CALL_STATUSES = [
  'completed',
  'answered',
  'no_answer',
  'missed',
  'busy',
  'voicemail',
  'failed',
] as const;

const OUTCOME: Record<(typeof PROVIDER_CALL_STATUSES)[number], string> = {
  completed: 'connected',
  answered: 'connected',
  no_answer: 'no_answer',
  missed: 'no_answer',
  failed: 'no_answer',
  busy: 'busy',
  voicemail: 'voicemail',
};

/** The one shape this CRM accepts. A provider's own format must be mapped to it. */
export class CallWebhookDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(120) call_id: string;
  @IsIn(['inbound', 'outbound']) direction: 'inbound' | 'outbound';
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(30) from: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(30) to: string;
  /** The salesperson's number, when it is neither `from` (outbound) nor `to` (inbound). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  agent_number?: string;
  @IsDateString() started_at: string;
  @IsOptional() @IsInt() @Min(0) @Max(86400) duration_seconds?: number;
  @IsIn(PROVIDER_CALL_STATUSES as readonly string[])
  status: (typeof PROVIDER_CALL_STATUSES)[number];
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  recording_url?: string;
}

export class CallEventQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(['logged', 'unmatched_agent', 'unmatched_party', 'ambiguous_party'])
  match_status?: string;
}

interface Party {
  lead_id: number | null;
  customer_id: number | null;
  name: string;
}

/**
 * Automatic call logging through a cloud-telephony provider: calls go through the provider's
 * number and it reports each one here. (A web app cannot read a phone's own call log.)
 * A call is logged as a sales activity only when both ends are recognised without guessing:
 * the salesperson by the phone number on their team profile, the other end by exactly one
 * lead or customer. Everything else is kept, unlogged, for an administrator to look at.
 */
@Injectable()
export class CrmTelephonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly fieldRules: CrmFieldRulesService,
  ) {}

  private async agentFor(instituteId: string, number: string) {
    const key = normPhone(number);
    if (!key) return null;
    const [profiles, logins] = await Promise.all([
      this.prisma.crmSalesperson.findMany({
        where: {
          institute_id: instituteId,
          is_active: true,
          phone: { not: null },
        },
      }),
      this.prisma.crmUserDynamicRole.findMany({
        where: { institute_id: instituteId, is_active: true },
        select: { eddva_user_id: true },
      }),
    ]);
    const active = new Set(logins.map((l) => l.eddva_user_id));
    const matches = profiles.filter(
      (p) => active.has(p.eddva_user_id) && normPhone(p.phone) === key,
    );
    return matches.length === 1 ? matches[0] : null;
  }

  private async partyFor(
    instituteId: string,
    number: string,
    agentId: string,
  ): Promise<Party | 'none' | 'ambiguous'> {
    const key = normPhone(number);
    if (!key) return 'none';
    const leads = await this.prisma.crmLead.findMany({
      where: {
        institute_id: instituteId,
        phone_norm: key,
        archived_at: null,
        status: { in: ['open', 'on_hold'] },
      },
      select: {
        lead_id: true,
        customer_id: true,
        name: true,
        assigned_to: true,
      },
    });
    const mine = leads.filter((l) => l.assigned_to === agentId);
    const pool = mine.length ? mine : leads;
    if (pool.length === 1) {
      const { lead_id, customer_id, name } = pool[0];
      return { lead_id, customer_id, name };
    }
    if (pool.length > 1) return 'ambiguous';
    const customers = await this.prisma.crmCustomer.findMany({
      where: {
        institute_id: instituteId,
        phone_norm: key,
        archived_at: null,
      },
      select: { customer_id: true, name: true },
    });
    if (customers.length === 1) {
      return {
        lead_id: null,
        customer_id: customers[0].customer_id,
        name: customers[0].name,
      };
    }
    return customers.length > 1 ? 'ambiguous' : 'none';
  }

  async receive(token: string | undefined, dto: CallWebhookDto) {
    const owner = token
      ? await this.fieldRules.instituteForWebhookToken(token)
      : null;
    if (!owner) throw new UnauthorizedException('Unknown webhook token');
    const inst = owner.institute_id;
    const key = {
      institute_id_provider_call_id: {
        institute_id: inst,
        provider_call_id: dto.call_id,
      },
    };
    const seen = await this.prisma.crmCallEvent.findUnique({ where: key });
    if (seen) return { duplicate: true, match_status: seen.match_status };

    const startedAt = new Date(dto.started_at);
    if (startedAt.getTime() > Date.now() + CLOCK_SKEW_MS) {
      throw new BusinessException(
        'INVALID_DATE',
        'started_at is in the future',
      );
    }
    const agentNumber =
      dto.agent_number ?? (dto.direction === 'outbound' ? dto.from : dto.to);
    const otherNumber = dto.direction === 'outbound' ? dto.to : dto.from;
    const agent = await this.agentFor(inst, agentNumber);
    const party = agent
      ? await this.partyFor(inst, otherNumber, agent.eddva_user_id)
      : null;
    const matchStatus = !agent
      ? 'unmatched_agent'
      : party === 'ambiguous'
        ? 'ambiguous_party'
        : party === 'none'
          ? 'unmatched_party'
          : 'logged';
    const seconds = dto.duration_seconds ?? 0;
    const outcome = OUTCOME[dto.status];
    await this.core.settings(inst);
    try {
      await this.prisma.$transaction(async (tx) => {
        let activityId: number | null = null;
        const found = typeof party === 'object' ? party : null;
        if (matchStatus === 'logged' && agent && found) {
          const activity = await tx.crmActivity.create({
            data: {
              institute_id: inst,
              lead_id: found.lead_id,
              customer_id: found.customer_id,
              type: 'call',
              direction: dto.direction,
              subject: `Call with ${found.name}`,
              notes: 'Logged automatically by the phone system',
              outcome,
              duration_minutes:
                outcome === 'connected'
                  ? Math.min(1440, Math.ceil(seconds / 60))
                  : 0,
              occurred_at: startedAt,
              user_id: agent.eddva_user_id,
              user_name: agent.name,
              branch_id: agent.branch_id,
            },
          });
          activityId = activity.activity_id;
          if (found.lead_id)
            await this.core.touchLead(tx, found.lead_id, startedAt);
        }
        await tx.crmCallEvent.create({
          data: {
            institute_id: inst,
            provider_call_id: dto.call_id,
            direction: dto.direction,
            from_number: dto.from,
            to_number: dto.to,
            agent_number: dto.agent_number ?? null,
            started_at: startedAt,
            duration_seconds: seconds,
            call_status: dto.status,
            recording_url: dto.recording_url ?? null,
            user_id: agent?.eddva_user_id ?? null,
            lead_id: found?.lead_id ?? null,
            customer_id: found?.customer_id ?? null,
            activity_id: activityId,
            match_status: matchStatus,
          },
        });
      });
    } catch (err) {
      // The provider sent the same call twice at once; the other request recorded it.
      if (isUniqueViolation(err)) return { duplicate: true };
      throw err;
    }
    return { duplicate: false, match_status: matchStatus };
  }

  async list(actor: CrmPlatformUser, q: CallEventQueryDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where = {
      institute_id: actor.institute_id,
      ...(q.match_status ? { match_status: q.match_status } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmCallEvent.findMany({
        where,
        orderBy: { started_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.crmCallEvent.count({ where }),
    ]);
    const names = await this.core.userNames(
      actor.institute_id,
      rows.map((r) => r.user_id),
    );
    return {
      data: rows.map((r) => ({
        ...r,
        user_name: r.user_id ? (names.get(r.user_id) ?? r.user_id) : null,
      })),
      pagination: buildMeta(total, page, limit),
    };
  }
}
