import type { NextConfig } from "next";
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SECURITY_HEADERS } from "@/lib/security-headers";
import { LOCALES } from '@/lib/locale';

const dictionaryHash = createHash('sha256');
for (const locale of LOCALES) dictionaryHash.update(readFileSync(`src/i18n/${locale}.json`));

const nextConfig: NextConfig = {
  output: 'standalone',
  // Do not reuse local dictionaries with a different set of translations.
  env: { NEXT_PUBLIC_JPLRC_DICTIONARY_REVISION: dictionaryHash.digest('hex') },
  // Covers Worker/SSR responses (HTML, API routes, redirects). Static assets
  // served directly by Cloudflare are covered in public/_headers.
  // CSP is deliberately report-only; see src/lib/security-headers.ts.
  async headers() {
    return [
      // Artist HTML carries first-paint song titles scoped to the current
      // session. `force-dynamic` alone does not stop a shared CDN/worker cache
      // from storing that personalized response; the same contract as the
      // `/api/artists` JSON keeps private titles off shared caches (issue #720).
      { source: '/artists/:name*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] },
      { source: '/:path*', headers: SECURITY_HEADERS },
    ];
  },
};

export default nextConfig;

// Cloudflare's local workerd bridge is only needed for `next dev`.
// Loading it during a Linux/Alpine production build attempts to spawn the
// glibc-targeted workerd binary, which is unavailable in the Docker image.
// dev:practice uses the same Node SQLite migrations as local production.
if (process.env.NODE_ENV === 'development' && process.env.JPLRC_LOCAL_PRACTICE !== '1') {
  import('@opennextjs/cloudflare').then((m) => m.initOpenNextCloudflareForDev());
}
