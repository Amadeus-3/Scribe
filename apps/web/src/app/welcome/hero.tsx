'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PlurafoldWordmark } from '@/components/brand';
import { Artwork, Icon, formats } from './campaign';

const steps = [
  {
    title: 'Set the direction.',
    copy: 'Choose a brand and give Plurafold a topic, a keyword or a published article. Your style guide sets the voice.',
  },
  {
    title: 'Build the campaign.',
    copy: 'Choose the formats you need. AI drafts the copy and lays out the visuals. Plan the release on your editorial calendar.',
  },
  {
    title: 'Review every piece.',
    copy: 'Edit the work, collect client feedback and approve each piece. Your approval sends articles to your CMS and makes social files available without a watermark.',
  },
] as const;

function Scene({ index }: { index: number }) {
  return (
    <div className={'scene scene-' + index} aria-hidden="true">
      {index === 0 ? (
        <div className="brief">
          <small>Campaign brief</small>Take the long way home. A field guide for first-time trail
          runners.<span>Outdoor · Editorial</span>
        </div>
      ) : index === 1 ? (
        formats.slice(1, 4).map((format) => (
          <div key={format.key}>
            <Artwork format={format} />
          </div>
        ))
      ) : (
        <div className="proof">
          <Artwork format={formats[0]} />
          <span>
            <Icon path="M4 12l5 5L20 6" />
            Approved by editor
          </span>
        </div>
      )}
    </div>
  );
}

function Workflow({ step, select }: { step: number; select: (n: number) => void }) {
  return (
    <section className="workflow" id="workflow" aria-labelledby="workflow-title">
      <div>
        <h2 id="workflow-title">
          How it <em>works.</em>
        </h2>
        {steps.map(({ title, copy }, i) => (
          <div className="step" key={title}>
            <button
              type="button"
              aria-expanded={step === i}
              aria-disabled={step === i}
              onClick={() => select(i)}
            >
              <span>0{i + 1}</span>
              {title}
              <Icon path={step === i ? 'M3 12h18' : 'M3 12h18M12 3v18'} />
            </button>
            {step === i && <p>{copy}</p>}
          </div>
        ))}
      </div>
      <Scene index={step} key={step} />
    </section>
  );
}

const arrow = 'M5 12h14m-6-6 6 6-6 6';
const close = 'M5 5l14 14M19 5 5 19';

export function Hero({ signedIn }: { signedIn: boolean }) {
  const studioUrl = signedIn ? '/' : '/login';
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const [mobile, setMobile] = useState(false);
  const [step, setStep] = useState(0);
  const [slide, setSlide] = useState(0);
  const [tour, setTour] = useState(false);
  const [freeze, setFreeze] = useState(false);
  const [playing, setPlaying] = useState(false);
  const format = formats[slide] ?? formats[0];
  const stage = steps[slide] ?? steps[0];
  const count = tour ? steps.length : formats.length;

  function closeNav() {
    setMobile(false);
    if (menu.current) menu.current.open = false;
  }

  useEffect(() => {
    function dismiss(event: Event) {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && menu.current)
        menu.current.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') closeNav();
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  function show(index: number, isTour = false) {
    closeNav();
    setFreeze(false);
    setTour(isTour);
    setSlide(index);
    setPlaying(isTour && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    dialog.current?.showModal();
  }

  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (slide === steps.length - 1) setPlaying(false);
      else setSlide(slide + 1);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [slide, playing]);

  function move(dir: number) {
    setPlaying(false);
    setFreeze(false);
    setSlide((slide + dir + count) % count);
  }

  return (
    <>
      <header>
        <a href="#top" onClick={closeNav} aria-label="Plurafold home">
          <PlurafoldWordmark size="lg" variant="paper" />
        </a>
        <nav aria-label="Main" id="site-links" className={mobile ? 'expanded' : ''}>
          <details ref={menu}>
            <summary>
              Formats <Icon path="M6 9l6 6 6-6" size={15} />
            </summary>
            <div>
              {formats.map((item, i) => (
                <button key={item.key} onClick={() => show(i)}>
                  <Icon path={item.icon} />
                  {item.name}
                </button>
              ))}
            </div>
          </details>
          <a href="#workflow" onClick={closeNav}>
            How it works
          </a>
          <a href="#faq" onClick={closeNav}>
            FAQ
          </a>
        </nav>
        <Link href={studioUrl} className="sign">
          {signedIn ? 'Dashboard' : 'Sign in'} <Icon path="M5 19 19 5 M6 5h13v13" size={16} />
        </Link>
        <button
          className="mobile-toggle"
          aria-label="Menu"
          aria-controls="site-links"
          aria-expanded={mobile}
          onClick={() => setMobile(!mobile)}
        >
          <Icon size={23} path={mobile ? close : 'M3 8h18M3 16h18'} />
        </button>
      </header>
      <main onClick={closeNav}>
        <div className="intro">
          <div className="kicker">
            <svg viewBox="0 0 24 24" width="20" aria-hidden="true">
              {Array.from({ length: 6 }, (_, i) => (
                <path
                  key={i}
                  d="M12 0V24"
                  transform={'rotate(' + i * 30 + ' 12 12)'}
                  stroke="currentColor"
                  strokeWidth="2.7"
                />
              ))}
            </svg>
            AI content studio
          </div>
          <h1>
            One idea.{' '}
            <em>
              Every{' '}
              <span>
                format.
                <svg viewBox="0 0 300 26" fill="none" aria-hidden="true" preserveAspectRatio="none">
                  <path
                    d="M4 20 Q105 -3 294 11"
                    pathLength="1"
                    stroke="currentColor"
                    strokeWidth="6"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </em>
          </h1>
          <p>
            Turn a single brief into articles, carousels, and reels in your brand’s voice. You
            approve every piece.
          </p>
          <div className="actions">
            <Link className="open" href={studioUrl}>
              Open studio <Icon path={arrow} size={21} />
            </Link>
            <button onClick={() => show(0, true)}>
              <svg
                width="15"
                height="16"
                viewBox="0 0 15 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M2 2q0-2 2-1l10 6q1.5 1 0 2L4 15q-2 1-2-1Z" />
              </svg>
              Watch overview
            </button>
          </div>
        </div>
        <section className="showcase" aria-label="Sample campaign">
          <div className="fan">
            {formats.slice(0, 5).map((item, i) => (
              <button
                key={item.key}
                className={'piece piece-' + i}
                onClick={() => show(i)}
                aria-label={'Preview ' + item.name}
              >
                <Artwork format={item} />
                <span className="tag">
                  <Icon path={item.icon} size={15} />
                  {item.name}
                </span>
              </button>
            ))}
          </div>
          <button className="browse" onClick={() => show(0)}>
            Explore all formats <Icon path={arrow} />
          </button>
        </section>
        <Workflow step={step} select={setStep} />
      </main>
      <dialog
        ref={dialog}
        aria-labelledby="preview-title"
        onClose={() => setPlaying(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') move(1);
          if (e.key === 'ArrowLeft') move(-1);
        }}
      >
        <div className="viewer">
          <button className="close" aria-label="Close" onClick={() => dialog.current?.close()}>
            <Icon path={close} />
          </button>
          {tour ? (
            <Scene index={slide} key={slide} />
          ) : (
            <div className={freeze ? 'sample paused' : 'sample'}>
              <div key={slide}>
                <Artwork format={format} playing />
              </div>
            </div>
          )}
          <div className="info">
            <div aria-live="polite">
              <small>
                {tour ? 'How it works' : 'Sample campaign'} / 0{slide + 1} of 0{count}
              </small>
              <h2 id="preview-title">{tour ? stage.title : format.name}</h2>
              <p>{tour ? stage.copy : format.text}</p>
            </div>
            <div className="controls">
              <button aria-label="Previous" onClick={() => move(-1)}>
                <Icon path="M19 12H5l6 6m-6-6 6-6" />
              </button>
              {tour && (
                <button
                  aria-label={playing ? 'Pause overview' : 'Play overview'}
                  onClick={() => {
                    if (!playing && slide === count - 1) setSlide(0);
                    setPlaying(!playing);
                  }}
                >
                  <Icon path={playing ? 'M9 5v14 M15 5v14' : 'M6 4l13 8-13 8z'} />
                </button>
              )}
              {!tour && format.key === 'reel' && (
                <button
                  className="reel-toggle"
                  aria-label={freeze ? 'Play reel' : 'Pause reel'}
                  onClick={() => setFreeze(!freeze)}
                >
                  <Icon path={freeze ? 'M6 4l13 8-13 8z' : 'M9 5v14 M15 5v14'} />
                </button>
              )}
              <button aria-label="Next" onClick={() => move(1)}>
                <Icon path={arrow} />
              </button>
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
