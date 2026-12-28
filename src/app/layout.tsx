import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ViewTransitions } from '@/components/navigation/ViewTransitions';
import AppShell from '@/components/AppShell';
import { APP_ICON_REVISION } from '@/lib/app-icon';
import { APP_NAME_NEUTRAL, APP_NAME_SHORT, APP_DESCRIPTION } from '@/lib/app-identity';
import { configuredOrigin, readRequestLocaleForMetadata } from '@/lib/request-metadata';
import { loadDictionary } from '@/lib/i18n-dictionaries';

/**
 * Language-neutral shell metadata. `metadata` cannot await the request, so it
 * names the app in one language and `AppMetadataSync` swaps in
 * `common.appName` right after hydration (issue #273); `public/manifest.json`
 * carries the same neutral name for install surfaces. `metadataBase` comes
 * from the deployment env when set (issue #464); song routes additionally
 * absolute-ize their URLs from the request host so no page depends on it.
 */
export const metadata: Metadata = {
  ...(configuredOrigin ? { metadataBase: configuredOrigin } : {}),
  title: { default: APP_NAME_NEUTRAL, template: `%s · ${APP_NAME_SHORT}` },
  description: APP_DESCRIPTION,
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: APP_NAME_SHORT,
  },
  icons: {
    icon: [
      { url: `/icon.svg?v=${APP_ICON_REVISION}`, sizes: 'any', type: 'image/svg+xml' },
      { url: `/icon-16x16.png?v=${APP_ICON_REVISION}`, sizes: '16x16', type: 'image/png' },
      { url: `/icon-32x32.png?v=${APP_ICON_REVISION}`, sizes: '32x32', type: 'image/png' },
    ],
    shortcut: `/favicon.ico?v=${APP_ICON_REVISION}`,
    apple: [{ url: `/apple-touch-icon.png?v=${APP_ICON_REVISION}`, sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await readRequestLocaleForMetadata();
  const dictionary = await loadDictionary(locale);
  return (
    <html lang={locale}>
      <head>
        <meta name="theme-color" content="#0a0a0a" id="theme-color-meta" />
        <script dangerouslySetInnerHTML={{ __html: `
          (function() {
            var t = localStorage.getItem('jplrc-theme');
            var dark = t === 'light' ? false : true;
            if (t !== 'light' && t !== 'dark') {
              dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            }
            document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
            var meta = document.getElementById('theme-color-meta');
            if (meta) meta.setAttribute('content', dark ? '#0a0a0a' : '#ffffff');
          })();
        `}} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      </head>
      <body>
        <ViewTransitions>
          <AppShell initialLocale={locale} initialDictionary={dictionary}>{children}</AppShell>
        </ViewTransitions>
      </body>
    </html>
  );
}
