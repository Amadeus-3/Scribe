import {
  buildPdfFromImages,
  computeRenderHash,
  type RenderedFile,
  type Renderer,
  type StillJob,
  type VideoJob,
} from '@scribe/core';

interface PlaywrightBrowserLike {
  newContext(options?: Record<string, unknown>): Promise<{
    newPage(): Promise<{
      route(
        url: string,
        handler: (route: {
          request(): { url(): string };
          continue(): Promise<void>;
          abort(errorCode?: string): Promise<void>;
        }) => Promise<void> | void,
      ): Promise<void>;
      setViewportSize(size: { width: number; height: number }): Promise<void>;
      setContent(
        html: string,
        options?: { waitUntil?: 'load' | 'domcontentloaded' },
      ): Promise<void>;
      screenshot(options: { type: 'png'; omitBackground?: boolean }): Promise<Buffer>;
    }>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
}

/**
 * Network-isolated headless Chromium renderer (`playwright-core`) for production
 * still and PDF rendering inside `apps/renderer`.
 */
export class PlaywrightChromiumRenderer implements Renderer {
  constructor(private readonly executablePath?: string) {}

  async renderStills(job: StillJob): Promise<RenderedFile[]> {
    const pw = (await import('playwright-core')) as unknown as {
      chromium: { launch(opts: Record<string, unknown>): Promise<PlaywrightBrowserLike> };
    };
    const options = {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    };
    const browser = this.executablePath
      ? await pw.chromium.launch({ ...options, executablePath: this.executablePath })
      : await pw.chromium.launch(options).catch((err: unknown) => {
          // The image ships the matching Chromium. A developer machine often has
          // only a regular Chrome, which draws these pages just as well.
          if (err instanceof Error && err.message.includes("Executable doesn't exist")) {
            return pw.chromium.launch({ ...options, channel: 'chrome' });
          }
          throw err;
        });

    const results: RenderedFile[] = [];
    const pdfFrames: Array<{ imageBytes: Buffer; width: number; height: number }> = [];

    try {
      const context = await browser.newContext({
        offline: true,
        javaScriptEnabled: false,
      });
      const page = await context.newPage();
      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith('data:') || url === 'about:blank') {
          await route.continue();
          return;
        }
        await route.abort('blockedbyclient');
      });

      for (const frame of job.frames) {
        if (job.cachedHashes?.has(frame.renderHash)) {
          continue;
        }
        await page.setViewportSize({ width: frame.width, height: frame.height });
        await page.setContent(frame.html, { waitUntil: 'load' });
        const pngBytes = await page.screenshot({
          type: 'png',
          omitBackground: frame.transparent ?? false,
        });

        results.push({
          role: job.frames.length === 1 ? 'cover' : 'slide',
          index: frame.index,
          renderHash: frame.renderHash,
          mimeType: 'image/png',
          bytes: pngBytes,
          width: frame.width,
          height: frame.height,
        });
        pdfFrames.push({ imageBytes: pngBytes, width: frame.width, height: frame.height });
      }
      await context.close();
    } finally {
      await browser.close();
    }

    if (job.producePdf && pdfFrames.length > 0) {
      const pdfBytes = await buildPdfFromImages(pdfFrames, job.pdfTitle ?? job.assetId);
      const firstFrame = job.frames[0];
      results.push({
        role: 'pdf',
        index: 0,
        renderHash: computeRenderHash({
          templateId: 'pdf',
          brandKitVersion: job.version,
          language: 'und',
          aspectRatio: 'doc',
          colorScheme: 'light',
          slotSpec: job.frames.map((f) => f.renderHash),
        }),
        mimeType: 'application/pdf',
        bytes: pdfBytes,
        width: firstFrame?.width ?? 1080,
        height: firstFrame?.height ?? 1350,
      });
    }

    return results;
  }

  async renderVideo(_job: VideoJob): Promise<RenderedFile> {
    throw new Error(
      'Static Chromium renderer does not encode video directly; use renderReelMp4 pipeline',
    );
  }
}
