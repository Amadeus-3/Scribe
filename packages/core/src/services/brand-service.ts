import type { Brand, BrandStatus, PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import type { Db } from '../db/types';
import {
  BrandInputSchema,
  BrandStatusSchema,
  BrandUpdateSchema,
  slugifyBrandName,
} from '../domain/brand';
import { DEFAULT_ORGANIZATION_ID, ensureDefaultOrganization } from '../tenancy/organization';
import { assertBrandInScope, brandWhere, type TenantScope } from '../tenancy/scope';

export interface BrandDTO {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  primaryUrl: string;
  status: BrandStatus;
  languages: string[];
  timezone: string;
  siteCount: number;
  createdAt: Date;
  updatedAt: Date;
}

type BrandWithCount = Brand & { _count?: { sites: number } };

function toBrandDTO(brand: BrandWithCount): BrandDTO {
  return {
    id: brand.id,
    organizationId: brand.organizationId,
    name: brand.name,
    slug: brand.slug,
    primaryUrl: brand.primaryUrl,
    status: brand.status,
    languages: brand.languages,
    timezone: brand.timezone,
    siteCount: brand._count?.sites ?? 0,
    createdAt: brand.createdAt,
    updatedAt: brand.updatedAt,
  };
}

async function resolveUniqueBrandSlug(
  tx: Db,
  organizationId: string,
  baseSlug: string,
  excludeBrandId?: string,
): Promise<string> {
  let candidate = baseSlug;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const existing = await tx.brand.findUnique({
      where: { organizationId_slug: { organizationId, slug: candidate } },
      select: { id: true },
    });
    if (!existing || existing.id === excludeBrandId) {
      return candidate;
    }
    candidate = `${baseSlug}-${suffix}`;
  }
  return `${baseSlug}-${Date.now().toString(36)}`;
}

export async function listBrands(
  db: PrismaClient,
  actor: Actor,
  scope?: TenantScope,
): Promise<BrandDTO[]> {
  authorize(actor, 'brand.read', scope);
  const rows = await db.brand.findMany({
    where: brandWhere(scope),
    include: { _count: { select: { sites: true } } },
    orderBy: [{ status: 'asc' }, { name: 'asc' }],
  });
  return rows.map(toBrandDTO);
}

export async function getBrand(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: TenantScope,
): Promise<BrandDTO | null> {
  authorize(actor, 'brand.read', { ...scope, brandId: id });
  const row = await db.brand.findFirst({
    where: { id, ...brandWhere(scope) },
    include: { _count: { select: { sites: true } } },
  });
  return row ? toBrandDTO(row) : null;
}

export async function createBrand(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
  scope?: TenantScope,
): Promise<BrandDTO> {
  const organizationId = scope?.organizationId ?? actor.organizationId ?? DEFAULT_ORGANIZATION_ID;
  authorize(actor, 'brand.create', { organizationId });
  const data = BrandInputSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    if (organizationId === DEFAULT_ORGANIZATION_ID) {
      await ensureDefaultOrganization(tx);
    }

    const baseSlug = data.slug ?? slugifyBrandName(data.name);
    const slug = data.slug
      ? data.slug
      : await resolveUniqueBrandSlug(tx, organizationId, baseSlug);

    const created = await tx.brand.create({
      data: {
        organizationId,
        name: data.name,
        slug,
        primaryUrl: data.primaryUrl,
        languages: data.languages,
        timezone: data.timezone,
      },
      include: { _count: { select: { sites: true } } },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brand.created',
      entityType: 'Brand',
      entityId: created.id,
      organizationId,
      brandId: created.id,
      metadata: {
        name: created.name,
        slug: created.slug,
        primaryUrl: created.primaryUrl,
      },
    });

    return toBrandDTO(created);
  });
}

export async function updateBrand(
  db: PrismaClient,
  actor: Actor,
  id: string,
  rawInput: unknown,
  scope?: TenantScope,
): Promise<BrandDTO> {
  const data = BrandUpdateSchema.parse(rawInput);
  return db.$transaction(async (tx) => {
    const scoped = await assertBrandInScope(tx, id, scope);
    authorize(actor, 'brand.update', { organizationId: scoped.organizationId, brandId: id });

    const slug = data.slug
      ? await resolveUniqueBrandSlug(tx, scoped.organizationId, data.slug, id)
      : undefined;

    const updated = await tx.brand.update({
      where: { id },
      data: {
        name: data.name,
        primaryUrl: data.primaryUrl,
        ...(slug ? { slug } : {}),
        ...(data.languages ? { languages: data.languages } : {}),
        ...(data.timezone ? { timezone: data.timezone } : {}),
      },
      include: { _count: { select: { sites: true } } },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brand.updated',
      entityType: 'Brand',
      entityId: id,
      organizationId: scoped.organizationId,
      brandId: id,
      metadata: {
        name: updated.name,
        slug: updated.slug,
        primaryUrl: updated.primaryUrl,
      },
    });

    return toBrandDTO(updated);
  });
}

export async function setBrandStatus(
  db: PrismaClient,
  actor: Actor,
  id: string,
  rawStatus: BrandStatus,
  scope?: TenantScope,
): Promise<BrandDTO> {
  const status = BrandStatusSchema.parse(rawStatus);
  const actionName = status === 'ARCHIVED' ? 'brand.archive' : 'brand.update';

  return db.$transaction(async (tx) => {
    const scoped = await assertBrandInScope(tx, id, scope);
    authorize(actor, actionName, { organizationId: scoped.organizationId, brandId: id });

    const updated = await tx.brand.update({
      where: { id },
      data: { status },
      include: { _count: { select: { sites: true } } },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brand.status.changed',
      entityType: 'Brand',
      entityId: id,
      organizationId: scoped.organizationId,
      brandId: id,
      metadata: { status },
    });

    return toBrandDTO(updated);
  });
}
