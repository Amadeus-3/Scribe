import { openClientShare, prisma } from '@scribe/core';
import { ClientReview } from '@/components/client-review';

export const dynamic = 'force-dynamic';

export default async function ClientSharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const share = await openClientShare(prisma, token);

  if (!share) {
    // The same answer for every reason, so guessing a link teaches nothing.
    return (
      <div className="rounded-[4px] border border-border bg-panel p-8 text-center">
        <h1 className="text-xl font-bold">This link is not active</h1>
        <p className="mt-2 text-sm text-muted">
          It may have expired. Please ask the person who sent it for a new one.
        </p>
      </div>
    );
  }

  return <ClientReview token={token} share={share} />;
}
