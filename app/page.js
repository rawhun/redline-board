import Arena from './arena.js';
import Method from './method.js';
import { HeroArtwork } from './portraits.js';

function Emblem() {
  return <svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor"><path d="M0 0h32v32H0z"/><path d="m6 26 7-20h6l-7 20zm10 0 7-20h4l-7 20z" fill="#17120f"/></svg>;
}

function Arrow() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 12h14m-6-6 6 6-6 6"/></svg>;
}

export default function Home() {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site-header nav">
        <div className="wrap header-inner">
          <a className="brand" href="/" aria-label="Redline Board home"><Emblem/><span>REDLINE<span className="brand-board"> BOARD</span></span></a>
          <nav aria-label="Main navigation">
            <a className="running-link" href="#method">How it works</a>
            <a className="api-link" href="/api/v1/health" aria-label="API v1 health">API v1 <span aria-hidden="true">↗</span></a>
          </nav>
        </div>
      </header>
      <main id="main">
        {/* Software. Sharp ink, warm paper, and vermilion. Manga portrait stage and counter-rolls. */}
        <section className="hero" aria-labelledby="hero-title" data-enter>
          <div className="wrap hero-wrap">
            <div className="hero-grid">
              <div className="hero-copy">
                <p className="eyebrow">AI VENTURE PANEL</p>
                <h1 id="hero-title">PITCH THE<br/><span>BOARD.</span></h1>
                <p className="hero-lede">Six AI investors research your startup idea, challenge its numbers, and deliver an independent verdict.</p>
                <a className="pitch-link" href="#arena"><span>Pitch Idea</span><Arrow/></a>
                <p className="hero-note">Bring your own model<span aria-hidden="true"> / </span><span className="hero-note-break">No account required</span></p>
              </div>
              <div className="hero-art hero__art" data-visual="portrait">
                <HeroArtwork/>
              </div>
            </div>
            <ol className="hero-steps" aria-label="Pitch stages">
              <li><span aria-hidden="true">01</span> Connect a model</li>
              <li><span aria-hidden="true">02</span> Face the panel</li>
              <li><span aria-hidden="true">03</span> Get the brief</li>
            </ol>
          </div>
        </section>
        <Arena/>
        <Method/>
      </main>
      <footer className="site-footer">
        <div className="wrap footer-inner">
          <span className="brand"><Emblem/><span>REDLINE BOARD</span></span>
          <span>Open source under the MIT License</span>
        </div>
      </footer>
    </>
  );
}
