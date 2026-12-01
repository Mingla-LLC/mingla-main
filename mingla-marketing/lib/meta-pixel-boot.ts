// #4238 — the Meta pixel from first paint.
//
// Ads clicks were landing but Meta counted only ~30% of them as landing page
// views (30 Nov, Lagos Host campaign). The pixel's PageView fired only after
// the page's ~210 KB of JS hydrated, the root provider's effect ran and
// lib/marketing-pixels.ts was imported, which on a phone in the Facebook
// in-app browser on mobile data takes seconds; anyone who left before that was
// never counted and Meta got less signal to optimise on.
//
// This inline <head> script sends the Meta base code and one PageView before
// hydration. It keeps I-4238-MARKETING-PIXEL-CONSENT-GATED: it reads the same
// stored choice (mingla_privacy_v2, then the legacy mingla_consent_v1) and the
// same Global Privacy Control default as isMarketingAdsOn, and the same private
// pages as isPixelPrivatePage, and does nothing when ads are off. It creates
// the same `fbq` queue and `data-mingla-pixel="meta"` marker bootMeta does, so
// lib/marketing-pixels.ts sees Meta as booted, does not init it twice, and
// skips its own Meta PageView for this path (window.__minglaMetaEarlyPage).
// A later turn-off still removes it (stopMarketingPixels).

import { ANALYTICS_PRIVATE_PREFIXES } from '@/lib/analytics-private-routes'

export const META_PIXEL_SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js'

/** The inline script, or '' when no valid Meta pixel id is configured. */
export function metaPixelBootScript(id: string | null | undefined): string {
  const pixelId = (id ?? '').trim()
  if (!/^\d{5,20}$/.test(pixelId)) return ''
  return (
    '(function(){try{var w=window,d=document,l=w.location,p=l.pathname,s=l.search,n=navigator;' +
    `var pr=${JSON.stringify(ANALYTICS_PRIVATE_PREFIXES)};` +
    'for(var i=0;i<pr.length;i++){if(p.indexOf(pr[i])===0)return}' +
    "if(/^\\/tools\\/[^/]+\\/report\\/?$/.test(p))return;" +
    "if(new URLSearchParams(s).has('t'))return;" +
    'var ads,ls=w.localStorage;' +
    "try{var c=JSON.parse(ls.getItem('mingla_privacy_v2'));if(c&&typeof c.analytics==='boolean'&&typeof c.ads==='boolean')ads=c.ads}catch(e){}" +
    "if(ads===undefined){try{var o=JSON.parse(ls.getItem('mingla_consent_v1')),v=o&&(o.value||o.choice);if(v==='granted')ads=true;else if(v==='denied')ads=false}catch(e){}}" +
    'if(ads===undefined)ads=n.globalPrivacyControl!==true;' +
    'if(!ads||w.fbq)return;' +
    'var f=function(){var a=Array.prototype.slice.call(arguments);if(typeof f.callMethod==="function")f.callMethod.apply(f,a);else f.queue.push(a)};' +
    "f.queue=[];f.push=f;f.loaded=true;f.version='2.0';w.fbq=f;w._fbq=f;" +
    "var t=d.createElement('script');t.async=true;" +
    `t.src=${JSON.stringify(META_PIXEL_SCRIPT_URL)};` +
    "t.setAttribute('data-mingla-pixel','meta');d.head.appendChild(t);" +
    `f.disablePushState=true;f('init',${JSON.stringify(pixelId)});f('track','PageView');` +
    'w.__minglaMetaEarlyPage=p' +
    '}catch(e){}})()'
  )
}
