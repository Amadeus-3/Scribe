import type { CSSProperties } from 'react';
import summit from './art/summit.webp';
import road from './art/road.webp';
import lake from './art/lake.webp';
import shoe from './art/shoe.webp';
import runner from './art/runner.webp';
import sunset from './art/sunset.webp';

export const formats = [
  {
    name: 'Social post',
    image: runner,
    key: 'post',
    icon: 'M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M16 9h.1',
    text: 'Pair a single image with a short caption. Set the colours and type once for each brand.',
  },
  {
    name: 'Article',
    image: lake,
    key: 'article',
    icon: 'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h5',
    text: 'Build a search-friendly guide around a keyword. Check the draft, links and SEO report before sending it to your CMS.',
  },
  {
    name: 'Reel',
    image: summit,
    key: 'reel',
    icon: 'M3 4h18v16H3z M3 9h18 M7 4l3 5 M14 4l3 5 M10 12l4 2.5-4 2.5z',
    text: 'Cut a vertical story into scenes with captions and a voiceover. Review the finished video before downloading it.',
  },
  {
    name: 'Carousel',
    image: shoe,
    key: 'carousel',
    icon: 'M3 3h13v13H3z M8 20h12V8',
    text: 'Break a guide into swipeable cards. Each slide has a single point, from the opening hook to the final recommendation.',
  },
  {
    name: 'Story',
    image: sunset,
    key: 'story',
    icon: 'M6 2.5h12v19H6z M10 18h4',
    text: 'Turn a moment from your campaign into a full-screen vertical graphic, ready for your team to post.',
  },
  {
    name: 'Slide deck',
    image: road,
    key: 'deck',
    icon: 'M2 4h20 M4 4v12h16V4 M12 16v5 M8 21l4-4 4 4',
    text: 'Give a longer idea room to breathe. Present it as a sequence of branded slides and share it with a client for feedback.',
  },
] as const;

export type Format = (typeof formats)[number];

export function Icon({ path, size = 18 }: { path: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

export function Artwork({ format, playing = false }: { format: Format; playing?: boolean }) {
  const style = { '--photo': 'url(' + format.image.src + ')' } as CSSProperties;
  return (
    <span className={'artwork ' + format.key} style={style} aria-hidden="true">
      <span className="photo" />
      {format.key === 'reel' &&
        (playing ? (
          <>
            {[road, runner, sunset].map((img, i) => (
              <span
                className="shot"
                key={img.src}
                style={{
                  backgroundImage: 'url(' + img.src + ')',
                  animationDelay: (i + 1) * 2 + 's',
                }}
              />
            ))}
            <span className="reel-copy">
              Further
              <br />
              afield.
            </span>
            <span className="timeline" />
          </>
        ) : (
          <span className="play">
            <svg width="42%" viewBox="0 0 20 20" fill="currentColor">
              <path d="M5 3Q5 1 7 2L18 9Q19.5 10 18 11L7 18Q5 19 5 17Z" />
            </svg>
          </span>
        ))}
      {format.key === 'article' && (
        <span className="publication">
          <small>Travel journal / 06</small>
          <strong>
            The quieter side
            <br />
            of the Alps
          </strong>
          <span className="byline">Field notes · 6 min read</span>
          <span className="excerpt">
            Halfway up the trail, the last cable car disappears behind the ridge. From here, the
            path is yours.
          </span>
        </span>
      )}
      {format.key === 'carousel' && (
        <>
          <span className="counter">1 / 5</span>
          <strong>
            Made for
            <br />
            the trail.
          </strong>
          <span className="swipe">
            Trail collection <Icon path="M3 12h18m-6-6 6 6-6 6" />
          </span>
        </>
      )}
      {format.key === 'story' && (
        <>
          <strong>
            Chasing
            <br />
            <i>daylight</i>
          </strong>
          <small>35° N / 111° W</small>
        </>
      )}
      {format.key === 'post' && (
        <strong>
          OFF
          <br />
          TRACK
        </strong>
      )}
      {format.key === 'deck' && (
        <strong>
          The long
          <br />
          way home.
        </strong>
      )}
    </span>
  );
}
