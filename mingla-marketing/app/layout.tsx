import type { Metadata, Viewport } from 'next'
import { GoogleAnalytics } from '@next/third-parties/google'
import { inter, mochiy, nunito } from './fonts'
import './globals.css'
import { ContentProtection } from '@/components/marketing/content-protection'
import { PostHogProvider } from '@/components/marketing/posthog-provider'
import { ConsentBanner } from '@/components/marketing/consent-banner'
import { PopupMount } from '@/components/forms/popup-mount'
import { requireRouteContract, type SearchReadyRouteContract } from '@/lib/search/route-registry'
import { SITE_ORIGIN } from '@/lib/site'
import { SkipLink } from '@/components/marketing/skip-link'
import { DEVICE_PLATFORM_BOOT_SCRIPT } from '@/lib/device-platform-boot'
import { metaPixelBootScript } from '@/lib/meta-pixel-boot'

// #4238: the Meta pixel from first paint (ads-on visitors only; see lib/meta-pixel-boot.ts).
const META_PIXEL_BOOT_SCRIPT = metaPixelBootScript(process.env.NEXT_PUBLIC_META_PIXEL_ID)

// META-ORCH-1187 [Growth Analytics Hub] Phase 1 — LEG 1 (marketing web).
// GA4 Measurement ID — public by design (web-only). Single shared stream.
const GA4_MEASUREMENT_ID =
  process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID ?? 'G-Z4W3B9900S'

// GA4 consent command contract. These values are passed through the grant-only
// client boundary; neither the shim nor <GoogleAnalytics> exists before Accept.
const GA_CONSENT_DEFAULT_COMMAND = ['consent', 'default'] as const
const GA_CONSENT_DEFAULTS = {
  ad_storage: 'denied',
  analytics_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
} as const
void GA_CONSENT_DEFAULT_COMMAND
void GA_CONSENT_DEFAULTS

const homeRoute = requireRouteContract('/', 'search_ready') as SearchReadyRouteContract

// #4452 §2.14 (F-PB-1): viewport-fit=cover makes env(safe-area-inset-bottom)
// real in iOS Safari, so the privacy strip is pinned to the screen's bottom
// edge instead of riding on the moving toolbar.
// Invariant I-4452-PRIVACY-BAR-PINNED (declared in its test): viewportFit 'cover' + the strip fixed at bottom:0 with the inset height (lib/__tests__/issue-4452-privacy-bar.implementor.test.mjs).
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' }

export const metadata: Metadata = {
  title: { default: homeRoute.title, template: '%s — Mingla' },
  description: homeRoute.description,
  metadataBase: new URL(SITE_ORIGIN),
  applicationName: 'Mingla',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      {
        url: '/favicon.ico',
        type: 'image/x-icon',
        sizes: '32x32',
      },
      {
        url: '/icon.png',
        type: 'image/png',
        sizes: '512x512',
      },
    ],
    apple: [
      {
        url: '/apple-icon.png',
        type: 'image/png',
        sizes: '180x180',
      },
    ],
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // #4137 F-7: the boot script writes <html data-platform> before React
    // hydrates, so the html element suppresses that one expected difference.
    <html lang="en" className={`${mochiy.variable} ${nunito.variable} ${inter.variable}`} suppressHydrationWarning>
      <head>
        {/* #4137: device-aware CTA labels from first paint; see lib/device-platform-boot.ts. */}
        <script dangerouslySetInnerHTML={{ __html: DEVICE_PLATFORM_BOOT_SCRIPT }} />
        {META_PIXEL_BOOT_SCRIPT ? <script dangerouslySetInnerHTML={{ __html: META_PIXEL_BOOT_SCRIPT }} /> : null}
      </head>
      <body>
        <noscript>
          <style>{`.search-primary-answer{opacity:1!important;transform:none!important;filter:none!important}`}</style>
        </noscript>
        <SkipLink />
        {children}
        {/* #4452 §2.4: the page's pop-up form, only when one is published. */}
        <PopupMount />
        <ContentProtection />
        {/* META-ORCH-1187 — analytics (consent-gated). */}
        <PostHogProvider>
          <GoogleAnalytics gaId={GA4_MEASUREMENT_ID} />
        </PostHogProvider>
        <ConsentBanner />
      </body>
    </html>
  )
}
