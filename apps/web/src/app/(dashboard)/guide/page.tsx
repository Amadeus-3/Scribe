import { getOpenRouterCredentialSummary, prisma, siteWhere } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { STUDIO_ENABLED } from '@/lib/features';
import { routineSections, setupSteps } from '@/lib/guide';
import { Card, PageHeader, StepList } from '@/components/ui';

export default async function GuidePage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const [aiKey, sites] = await Promise.all([
    getOpenRouterCredentialSummary(prisma, actor),
    // Paused sites and archived brands are left out: their setup is on hold.
    prisma.site.findMany({
      where: {
        AND: [siteWhere(scope), { status: 'ACTIVE', brand: { status: { not: 'ARCHIVED' } } }],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        cmsCredentialsEnc: true,
        styleGuide: { select: { id: true } },
        _count: { select: { sitePosts: true, keywords: true } },
      },
    }),
  ]);

  const setup = setupSteps({
    role: actor.role,
    hasAiKey: aiKey.configured,
    brandIds: activeBrand
      ? [activeBrand.id]
      : brands.filter((brand) => brand.status !== 'ARCHIVED').map((brand) => brand.id),
    sites: sites.map((site) => ({
      id: site.id,
      name: site.name,
      hasLogin: site.cmsCredentialsEnc !== null,
      hasStyleGuide: site.styleGuide !== null,
      hasPosts: site._count.sitePosts > 0,
      hasKeywords: site._count.keywords > 0,
    })),
  });

  return (
    <div className="grid max-w-[860px] gap-5">
      <PageHeader
        eyebrow="Help"
        lead="Your"
        title="guide"
        description="What to do, in which order, and where. Each button opens the right screen."
      />
      <Card
        title="Set up a client"
        description={`Once for each client. Steps tick themselves off when they are done${
          activeBrand
            ? ` for ${activeBrand.name}.`
            : brands.length > 1
              ? ' for all your brands. Choose one at the top of the page to see only that one.'
              : '.'
        }`}
        padded={false}
      >
        <div className="p-2">
          <StepList steps={setup} />
        </div>
      </Card>
      {routineSections(actor.role)
        .filter((section) => STUDIO_ENABLED || !section.studio)
        .map((section) => (
          <Card
            key={section.title}
            title={section.title}
            description={section.description}
            padded={false}
          >
            <div className="p-2">
              <StepList steps={section.steps} progress={false} />
            </div>
          </Card>
        ))}
    </div>
  );
}
