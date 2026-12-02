import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './globals.css';

const title = 'Redline Board | AI venture diligence';
const description = 'Pitch your startup to six AI investors. Get a researched venture brief with independent verdicts and cost estimates.';

const siteUrl = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');

export const metadata = {
  metadataBase: URL.parse(siteUrl) ?? new URL('http://localhost:3000'),
  title, description,
  icons: { icon: '/mark.svg' },
  other: { 'site-kind': 'software', 'page-type': 'software' },
  openGraph: { title, description, type: 'website', siteName: 'Redline Board' },
  twitter: { card: 'summary_large_image', title, description },
};

export const viewport = { themeColor: '#141311' };

export default function Layout({ children }) {
  return (
    <html lang="en" className="m-enter" data-type="software" data-radius="sharp" data-buttons="arrow" data-motion="on">
      <body>{children}</body>
    </html>
  );
}
