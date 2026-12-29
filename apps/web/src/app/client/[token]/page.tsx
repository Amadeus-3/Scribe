import { openClientShare, prisma } from '@scribe/core';
import { ClientReview } from '@/components/client-review';

export const dynamic = 'force-dynamic';

export default async function ClientSharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const share = await openClientShare(prisma, token);

  if (!share) {
    // The same answer for every reason, so guessing a link teaches nothing.
    return (
      <div className="studio-surface border border-border bg-panel px-6 py-14 text-center">
        <h1 className="text-3xl font-semibold tracking-[-0.04em]">This link is not active</h1>
        <p className="mt-3 text-[15px] leading-6 text-muted">
          It may have expired. Please ask the person who sent it for a new one.
        </p>
      </div>
    );
  }

  return <ClientReview token={token} share={share} />;
}
