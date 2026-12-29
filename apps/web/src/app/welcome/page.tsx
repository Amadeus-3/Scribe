import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { needsSetup, prisma } from '@scribe/core';
import { absoluteUrl } from '@/lib/app-url';
import { getActor } from '@/lib/session';
import cover from './art/plurafold.jpg';
import Link from 'next/link';
import { PlurafoldWordmark } from '@/components/brand';
import { Hero } from './hero';
import { Icon } from './campaign';
import './welcome.css';

// The answer depends on the visitor and on whether an account exists, so the page
// must not be fixed at build time, when there is no database to ask.
export const dynamic = 'force-dynamic';

const questions = [
  [
    'What can I make with Plurafold?',
    'Start with an SEO article or go straight to social posts, carousels, stories, slide decks and reels. You can also turn a published article into a social campaign.',
  ],
  [
    'Can I work with more than one brand?',
    'Yes. Switch brands to see their content and calendar. Each brand can have its own colours, fonts and voice, and each site has its own writing guide.',
  ],
  [
    'Can clients review work without signing in?',
    'Yes. Send a private link to selected pieces. Clients can approve or ask for changes. Your team still makes the final publishing decision.',
  ],
  [
    'What happens after approval?',
    'Approved articles go to your connected CMS, as drafts by default. Approval unlocks watermark-free social files for download. Your team posts them to social channels.',
  ],
  [
    'How do I access the studio?',
    'Plurafold is self-hosted. The first person setting up an instance creates the administrator account. For an existing studio, ask an administrator for an invitation code.',
  ],
];

export function generateMetadata(): Metadata {
  const image = {
    url: absoluteUrl(cover.src),
    width: cover.width,
    height: cover.height,
    alt: 'Plurafold — One idea. Every format.',
  };
  return {
    openGraph: { images: [image] },
    twitter: { card: 'summary_large_image', images: [image] },
  };
}

export default async function Welcome() {
  // Until someone claims the administrator account, that is the only thing to do here.
  if (await needsSetup(prisma)) redirect('/setup');
  const actor = await getActor();
  return (
    <div className="plurafold" id="top">
      <Hero signedIn={Boolean(actor)} />
      <section className="questions" id="faq" aria-labelledby="faq-title">
        <h2 id="faq-title">
          Good to <em>know.</em>
        </h2>
        <div>
          {questions.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <Icon path="M4 12h16 M12 4v16" size={22} />
              </summary>
              <p>{a}</p>
            </details>
          ))}
          <Link href="/join">
            Join with an invite code <Icon path="M5 19 19 5 M6 5h13v13" />
          </Link>
        </div>
      </section>
      <footer>
        <a href="#top" aria-label="Plurafold home">
          <PlurafoldWordmark size="lg" variant="paper" />
        </a>
        <span>AI content studio</span>
        <a href="#top">
          Back to top <Icon path="M12 20V4M5 11l7-7 7 7" />
        </a>
      </footer>
    </div>
  );
}
