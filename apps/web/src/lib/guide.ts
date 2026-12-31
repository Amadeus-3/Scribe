import { can, type Action, type Actor } from '@scribe/core';

type Role = Actor['role'];

export interface GuideStep {
  label: string;
  description: string;
  /** Who may do this step. Absent when anyone can. */
  who?: 'Admin' | 'Admin or Editor';
  /** Where to do it. Absent when there is nothing to open, or this person may not do it. */
  href?: string;
}

export interface SetupStep extends GuideStep {
  done: boolean;
  /** Which sites still need this step, when there are several. */
  note?: string;
}

export interface GuideSection {
  title: string;
  /** Uses screens that are hidden from the menu when the studio is off. */
  studio: boolean;
  description: string;
  steps: GuideStep[];
}

export interface GuideSite {
  id: string;
  name: string;
  hasLogin: boolean;
  hasStyleGuide: boolean;
  hasPosts: boolean;
  hasKeywords: boolean;
}

export interface SetupState {
  role: Role;
  hasAiKey: boolean;
  brandIds: string[];
  sites: GuideSite[];
}

/** Read from the permission table, so the guide cannot promise a button people do not have. */
function access(role: Role, action: Action, href: string): Pick<GuideStep, 'who' | 'href'> {
  return {
    who: can('EDITOR', action) ? 'Admin or Editor' : 'Admin',
    href: can(role, action) ? href : undefined,
  };
}

function stillNeeded(names: string[]): string {
  const shown = names.slice(0, 3).join(', ');
  const more = names.length - 3;
  return `Still needed for ${shown}${more > 0 ? ` and ${more} more` : ''}.`;
}

/** What each client needs once. A step is ticked when every site has it. */
export function setupSteps({ role, hasAiKey, brandIds, sites }: SetupState): SetupStep[] {
  const [onlyBrand, ...otherBrands] = brandIds;
  const brandHref = !onlyBrand
    ? '/brands/new'
    : otherBrands.length > 0
      ? '/brands'
      : `/brands/${onlyBrand}/kit`;

  const perSite = (
    label: string,
    description: string,
    action: Action,
    isDone: (site: GuideSite) => boolean,
    place: string,
  ): SetupStep => {
    const missing = sites.filter((site) => !isDone(site));
    const target = missing[0] ?? (sites.length === 1 ? sites[0] : undefined);
    return {
      label,
      description,
      done: sites.length > 0 && missing.length === 0,
      note:
        sites.length > 1 && missing.length > 0
          ? stillNeeded(missing.map((site) => site.name))
          : undefined,
      ...access(role, action, target ? `/sites/${target.id}?tab=${place}` : '/sites'),
    };
  };

  return [
    {
      label: 'Add your OpenRouter key',
      description:
        'One key for all the AI work: text, pictures, voice, music and video. You do this once, not for each client.',
      done: hasAiKey,
      ...access(role, 'settings.update', '/settings#api-key'),
    },
    {
      label: 'Create the brand',
      description:
        'Give its name and website. Then open the brand kit and press “Read the website” to get suggestions for the logo, colors, fonts and tone.',
      done: brandIds.length > 0,
      ...access(role, 'brand.create', brandHref),
    },
    perSite(
      'Connect the site',
      'Add it on the Sites page, then save its WordPress or Strapi login in Setup. There you also choose what approving does: save a draft, or publish right away.',
      'site.credentials.manage',
      (site) => site.hasLogin,
      'setup#cms',
    ),
    perSite(
      'Save a style guide',
      'It tells the AI what the site is about and how to write. Press “Suggest with AI”, correct what it proposes, then save.',
      'styleGuide.update',
      (site) => site.hasStyleGuide,
      'setup#style-guide',
    ),
    perSite(
      'Load the existing posts',
      'Press “Sync existing posts”, so new articles can link to them and avoid repeating them. Skip this for a brand-new site.',
      'site.update',
      (site) => site.hasPosts,
      'setup#live-posts',
    ),
    perSite(
      'Add keywords',
      'One keyword becomes one article. Paste a list, or press “Find trending topics”.',
      'keyword.create',
      (site) => site.hasKeywords,
      'keywords',
    ),
  ];
}

/** What people do again and again, in the order they do it. */
export function routineSections(role: Role): GuideSection[] {
  return [
    {
      title: 'Write an article',
      studio: false,
      description: 'From a keyword to a post on the site.',
      steps: [
        {
          label: 'Start an article',
          description:
            'Open a site, go to Keywords and press “Generate” beside one. Writing takes a few minutes.',
          ...access(role, 'article.create', '/sites'),
        },
        {
          label: 'Wait for it in the Inbox',
          description:
            'It arrives once it is written and checked. The number in the menu shows how many pieces are waiting for you.',
          href: '/inbox',
        },
        {
          label: 'Read it and correct it',
          description:
            'Edit the text directly, or use “Regenerate with AI” and say what to change. Look for [VERIFY]: it marks a fact that you need to confirm.',
          ...access(role, 'article.edit', '/inbox'),
        },
        {
          label: 'Approve it, in two clicks',
          description:
            'Press the green Approve button, then confirm in the window that opens. Nothing is sent before the second click. The window says whether the article goes live or is saved as a draft.',
          ...access(role, 'article.approve', '/inbox'),
        },
        {
          label: 'Publish the draft',
          description:
            'If it was saved as a draft, open WordPress or Strapi and publish it there. If it went live, there is nothing left to do.',
        },
      ],
    },
    {
      title: 'Make posts and videos',
      studio: true,
      description: 'Posts, carousels, stories, slides and reels in the brand’s own look.',
      steps: [
        {
          label: 'Ask for campaign ideas',
          description:
            'Press “Suggest campaigns” and create the one you like, or give your own topic. For a single piece, use Assets.',
          ...access(role, 'campaign.create', '/campaigns'),
        },
        {
          label: 'Check each piece',
          description:
            'Pieces arrive in the Inbox one by one. Edit the words yourself, or press “Request changes”, say what to fix, then press “Rewrite with this feedback”.',
          ...access(role, 'asset.edit', '/inbox'),
        },
        {
          label: 'Approve and download',
          description:
            'Press “Approve for download”, then download the files and post them yourself. Plurafold never posts for you.',
          ...access(role, 'asset.approve', '/inbox'),
        },
      ],
    },
    {
      title: 'Get a client’s approval',
      studio: true,
      description: 'Your client needs no account, only a link.',
      steps: [
        {
          label: 'Create a private link',
          description:
            'Choose the client at the top of the page, then the pieces to show. Posts can be shared after you approve them, and articles while they wait for review.',
          ...access(role, 'clientShare.manage', '/calendar/share'),
        },
        {
          label: 'Copy it and send it',
          description:
            'Copy the link right away, because it is shown only once. If you lose it, press “Get a new link”.',
        },
        {
          label: 'Read the answer',
          description:
            'Change requests show at the top of your Inbox, and every answer is listed on the page where you made the link. An answer never publishes anything: that stays your decision.',
          href: '/inbox',
        },
      ],
    },
  ];
}
