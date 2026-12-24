import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../auth/authorize';
import { setEmailConfig } from '../notify/email-config';
import type { MailTransport } from '../notify/mailer';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { CLIENT_FEEDBACK_QUIET_MS, notifyTeamOfClientFeedback } from './client-feedback-email';
import { createClientShare, openClientShare, submitClientFeedback } from './client-share-service';

const db = getTestPrisma();
const appBaseUrl = 'https://scribe.example.com';

type Mail = Parameters<MailTransport['sendMail']>[0];
let sent: Mail[];
const createTransport = () => ({
  sendMail: async (mail: Mail) => {
    sent.push(mail);
  },
});
const notify = (feedback: { shareId: string; feedbackId: string }) =>
  notifyTeamOfClientFeedback(db, feedback, { appBaseUrl, createTransport });

let admin: Actor;
let token: string;
let assetIds: string[];

/** One answer, `secondsAgo` before now. */
async function say(index: number, secondsAgo: number, rest: Record<string, unknown> = {}) {
  const piece = (await openClientShare(db, token))?.pieces.find(
    (candidate) => candidate.title === `Post ${index}`,
  );
  const feedback = await submitClientFeedback(db, token, {
    itemId: piece?.itemId,
    version: 1,
    decision: 'APPROVED',
    clientName: 'Sara',
    ...rest,
  });
  await db.clientFeedback.update({
    where: { id: feedback.feedbackId },
    data: { createdAt: new Date(Date.now() - secondsAgo * 1000) },
  });
  return feedback;
}

beforeEach(async () => {
  sent = [];
  await truncateAll(db);
  admin = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).actor;
  await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' });
  await createTestUser(db, { email: 'viewer@test.local', role: 'VIEWER' });
  const { actor: gone } = await createTestUser(db, { email: 'gone@test.local', role: 'EDITOR' });
  await db.user.update({ where: { id: gone.id }, data: { status: 'DISABLED' } });
  await createTestUser(db, {
    email: 'owner@other-agency.test',
    role: 'ADMIN',
    organizationId: 'org_other',
  });
  await setEmailConfig(db, admin, {
    serverUrl: 'smtp://user:pass@smtp.example.com:587',
    from: 'scribe@example.com',
  });
  const brand = await createTestBrand(db, { name: 'Acme & Co' });
  assetIds = [];
  for (const index of [1, 2]) {
    const asset = await db.mediaAsset.create({
      data: {
        brandId: brand.id,
        kind: 'POST',
        status: 'APPROVED',
        title: `Post ${index}`,
        templateId: 'post.quote.v1',
        aspectRatio: '4:5',
        formatProfiles: ['instagram_feed'],
        spec: {},
        copy: {},
        aiDisclosure: {},
      },
    });
    assetIds.push(asset.id);
  }
  ({ token } = await createClientShare(db, admin, {
    brandId: brand.id,
    title: 'January',
    assetIds,
  }));
});

afterAll(async () => {
  await db.$disconnect();
});

describe('telling the team a client answered', () => {
  it('writes to the active Admins and Editors of that organisation only', async () => {
    const feedback = await say(1, 0, {
      decision: 'CHANGES_REQUESTED',
      comment: 'Use <b>our</b> slogan',
      clientName: '<img src=x onerror=alert(1)>',
    });
    expect(await notify(feedback)).toBe('sent');
    expect(sent).toHaveLength(1);
    const [mail] = sent;
    expect(mail?.to).toBe('admin@test.local, editor@test.local');
    expect(mail?.subject).toBe('Acme & Co: your client asked for changes');
    expect(mail?.text).toContain(`${appBaseUrl}/assets/${assetIds[0]}`);
    expect(mail?.text).toContain('Use <b>our</b> slogan');
    expect(mail?.html).toContain('Use &lt;b&gt;our&lt;/b&gt; slogan');
    expect(mail?.html).toContain('Acme &amp; Co');
    expect(mail?.html).not.toMatch(/<img|<b>/);
    // The secret in the client's address must not travel any further.
    expect(JSON.stringify(sent)).not.toContain(token);
  });

  it('sends one email for a round of answers, with the last word on each piece', async () => {
    const older = await say(2, 3600, { comment: 'An hour ago' });
    const first = await say(1, 50);
    const second = await say(1, 30, { decision: 'CHANGES_REQUESTED', comment: 'Wait, shorter' });
    const last = await say(2, 0);

    expect(await notify(older)).toBe('superseded');
    expect(await notify(first)).toBe('superseded');
    expect(await notify(second)).toBe('superseded');
    expect(await notify(last)).toBe('sent');
    expect(sent).toHaveLength(1);
    const text = sent[0]?.text ?? '';
    expect(text).toContain('Wait, shorter');
    expect(text.match(/Post 1/g)).toHaveLength(1);
    expect(text.match(/Post 2/g)).toHaveLength(1);
    expect(text).not.toContain('An hour ago');
  });

  it('says plainly when everything in the round was approved', async () => {
    expect(await notify(await say(1, 0))).toBe('sent');
    expect(sent[0]?.subject).toBe('Acme & Co: your client approved 1 piece');
  });

  it('does nothing when email is not set up', async () => {
    await db.providerCredential.deleteMany();
    const saved = { server: process.env.EMAIL_SERVER, from: process.env.EMAIL_FROM };
    delete process.env.EMAIL_SERVER;
    delete process.env.EMAIL_FROM;
    try {
      expect(await notify(await say(1, 0))).toBe('not_configured');
    } finally {
      if (saved.server !== undefined) process.env.EMAIL_SERVER = saved.server;
      if (saved.from !== undefined) process.env.EMAIL_FROM = saved.from;
    }
    expect(sent).toEqual([]);
  });

  it('waits long enough to gather a round, but not so long that it feels lost', () => {
    expect(CLIENT_FEEDBACK_QUIET_MS).toBeGreaterThanOrEqual(30_000);
    expect(CLIENT_FEEDBACK_QUIET_MS).toBeLessThanOrEqual(5 * 60_000);
  });
});
