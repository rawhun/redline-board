'use client';

import { useEffect, useRef } from 'react';

const stages = [
  [4, 'Connection options', 'Use a chat model from Gateway, Amazon Bedrock, Google Vertex AI, or Microsoft Foundry. Pick a different model for any investor.'],
  [6, 'Investor perspectives', 'The panel tests the pitch from the angles of capital, demand, finance, product, growth, and risk.'],
  [2, 'Evaluation passes', 'Every investor finishes their research before anyone votes. Download the resulting brief with the evidence, estimates, and individual decisions.'],
];

export default function Method() {
  const moment = useRef(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        entry.target.dataset.roll = 'on';
        observer.disconnect();
      }
    }, { threshold: 0.35 });
    observer.observe(moment.current);
    return () => observer.disconnect();
  }, []);
  return (
    <section className="method" id="method" aria-labelledby="method-heading">
      <div className="wrap method-inner">
        <div>
          <p className="eyebrow">THE PROCESS</p>
          <h2 id="method-heading">Diligence before the vote.</h2>
        </div>
        <div className="method-grid" ref={moment} data-moment="counter-rolls">
          {stages.map(([count, heading, body]) => (
            <article key={heading}>
              <h3><span className="method-number"><span className="sr-only">{count} </span><span className="counter" aria-hidden="true"><span className="counter-strip">{Array.from({length: 11}, (_, index) => <span key={index}>{(count + index) % 10}</span>)}</span></span></span>{heading}</h3>
              <p>{body}</p>
            </article>
          ))}
        </div>
        <p className="method-note">The board’s decisions and dollar amounts are simulations for evaluating a business idea.</p>
      </div>
    </section>
  );
}
